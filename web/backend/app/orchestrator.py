"""TaxLens multi-agent team — concurrent specialist agents at RUNTIME.

A single goal is routed to a TEAM of specialist "agents" that run CONCURRENTLY and
then hand their pooled evidence to a Writer that composes one grounded answer.

Design (per BUILD_CONTRACT_V3.md — efficient + minimal NVIDIA intake):
  - The heavy specialists (research / corroboration / treaty / scenario / news) are
    DETERMINISTIC — they reuse the app's existing engines and NEVER call the LLM.
    They run in parallel on a stdlib ThreadPoolExecutor, and because sqlite
    connections are NOT shareable across threads, EACH specialist thread opens its
    OWN read-only db.connect().
  - The Vision specialist (only when an image is present) is the sole per-specialist
    LLM user, via assistant.decode_image (which is itself mock-safe).
  - The Writer is ONE llm.complete that synthesizes the final answer from the pooled
    claims/evidence. With no key (or on failure) it falls back to the deterministic
    corroboration answer.

mode: "live" iff the Writer LLM produced the answer; "mock" iff no key was configured;
otherwise "degraded" (a key was configured but the Writer call failed → deterministic
answer). A failing specialist becomes status "error" and the team carries on — this
function NEVER raises.

Public API (consumed by main.py's POST /api/orchestrate):
  - SPECIALISTS: list[dict]   — the roster metadata {name, role, kind}
  - route(goal, has_image) -> list[str]
  - orchestrate(con, ctx, goal, image=None, level="pro", profile_ctx="") -> dict
        {goal, mode, agents:[{name, role, kind, status, summary, ms}],
         answer, citations?, corroboration?}
"""
import re
import time
from concurrent.futures import ThreadPoolExecutor

from . import corroborate, retrieval, treaties, primary, scenario, digest, assistant, llm
from . import db


# ---------------------------------------------------------------------------
# Specialist roster — metadata only. Each specialist has a deterministic runnable
# (below) except the Writer, which is the one LLM synthesis pass.
# ---------------------------------------------------------------------------
SPECIALISTS = [
    {"name": "research", "role": "Retrieves grounded rate facts and source passages", "kind": "deterministic"},
    {"name": "corroboration", "role": "Cross-checks each figure across independent sources", "kind": "deterministic"},
    {"name": "treaty", "role": "Resolves the treaty withholding corridor", "kind": "deterministic"},
    {"name": "scenario", "role": "Models the cross-border structure end to end", "kind": "deterministic"},
    {"name": "news", "role": "Surfaces relevant recent developments", "kind": "deterministic"},
    {"name": "vision", "role": "Reads an uploaded form or tax-code screenshot", "kind": "llm"},
    {"name": "writer", "role": "Synthesizes the final grounded answer", "kind": "llm"},
]

_ROLE = {s["name"]: s["role"] for s in SPECIALISTS}
_KIND = {s["name"]: s["kind"] for s in SPECIALISTS}

# Which deterministic specialists run in the concurrent pool (writer/vision are handled
# separately: vision needs the raw image, writer runs last over the pooled evidence).
_POOL_SPECIALISTS = ("research", "corroboration", "treaty", "scenario", "news")

# Evidence caps — keep the Writer payload lean (prime principle: minimize NVIDIA intake).
_EVIDENCE_CHARS = 5000
_MAX_CITATIONS = 8
_WRITER_MAX_TOKENS = 900


# ---------------------------------------------------------------------------
# Routing — deterministic keyword router. Always include research + corroboration;
# add treaty / scenario / news by keywords, and vision when an image is present.
# ---------------------------------------------------------------------------
_TREATY_RE = re.compile(r"\b(treaty|treaties|withholding|wht|dividend|interest|royalt|"
                        r"double\s+tax|corridor|dta)\b", re.I)
_SCENARIO_RE = re.compile(r"\b(scenario|structure|holding|conduit|route|flow|chain|"
                          r"intermediary|repatriat|distribut|treaty[- ]?shop|leakage)\b", re.I)
_NEWS_RE = re.compile(r"\b(news|latest|recent|update|development|headline|digest|"
                      r"this\s+week|this\s+month|pillar\s*two|pillar\s*2|beps|announce|"
                      r"reform|proposal|ruling)\b", re.I)


def route(goal, has_image):
    """Choose the relevant specialists for this goal (deterministic keyword router).

    research + corroboration always run. treaty / scenario / news are added by
    keyword; treaty/scenario are also implied when the goal names two jurisdictions
    (a corridor). vision is added iff an image was supplied. writer always runs last.
    Returns an ordered, de-duped list of specialist names."""
    g = goal or ""
    chosen = ["research", "corroboration"]

    two_countries = _mentions_two_countries(g)

    if _TREATY_RE.search(g) or two_countries:
        chosen.append("treaty")
    if _SCENARIO_RE.search(g) or two_countries:
        chosen.append("scenario")
    if _NEWS_RE.search(g):
        chosen.append("news")
    if has_image:
        chosen.append("vision")
    chosen.append("writer")

    # De-dupe, keep order.
    seen, out = set(), []
    for n in chosen:
        if n not in seen:
            seen.add(n)
            out.append(n)
    return out


def _mentions_two_countries(goal):
    """True when the goal names at least two distinct KB jurisdictions (a corridor).
    Own read-only connection — this runs before the pool. Never raises."""
    try:
        con = db.connect()
    except Exception:
        return False
    try:
        return len(_countries_in(con, goal)) >= 2
    except Exception:
        return False
    finally:
        try:
            con.close()
        except Exception:
            pass


def _countries_in(con, goal):
    """All KB jurisdictions named in the goal, ORDERED BY POSITION IN THE TEXT and
    de-duped by iso2. The treaty/scenario specialists take countries[0]=payer,
    countries[1]=partner, so text order (not internal DB order) is what makes
    "from Ireland to the US" resolve as IE->US rather than inverting. Delegates to
    the shared retrieval helper so every corridor caller resolves direction alike."""
    return retrieval.countries_in_text_order(con, goal)


def _corridor_pair(goal, countries):
    """Pick the treaty corridor (payer, partner) from the detected countries.

    Default = first two in text order. BUT when the goal names 3+ countries AND
    explicitly mentions a treaty/withholding pair (e.g. "compare CIT in Peru and
    Chile and the US-Chile treaty dividends rate"), the first-two rule grabs the
    wrong pair (Peru→Chile). So with 3+ countries and a treaty keyword, choose the
    TWO countries mentioned NEAREST the keyword, keeping their text order."""
    if len(countries) < 3:
        return countries[0], countries[1]
    low = (goal or "").lower()
    kw = -1
    for k in ("treaty", "withholding", "wht"):
        kw = low.find(k)
        if kw >= 0:
            break
    if kw < 0:
        return countries[0], countries[1]
    _ALIAS = {"US": ["us", "u.s.", "usa", "united states"],
              "GB": ["uk", "u.k.", "united kingdom", "britain"],
              "AE": ["uae", "united arab emirates"],
              "KR": ["south korea", "korea"]}

    def pos(c):
        """Index of the country mention NEAREST the treaty keyword (a country can be
        named twice — 'Chile … the US-Chile treaty' — and the pair/direction must be
        judged from the mention next to the keyword, not the first one)."""
        best = None
        for a in [c["name"].lower()] + _ALIAS.get(c["iso2"], []):
            j = low.find(a)
            while j >= 0:
                if best is None or abs(j - kw) < abs(best - kw):
                    best = j
                j = low.find(a, j + 1)
        return best if best is not None else 1_000_000

    ranked = sorted(countries, key=lambda c: abs(pos(c) - kw))[:2]
    a, b = ranked[0], ranked[1]
    if pos(a) > pos(b):
        a, b = b, a
    return a, b


# ---------------------------------------------------------------------------
# Deterministic specialists. Each takes (goal) and opens its OWN db connection —
# NEVER share a sqlite connection across threads. Each returns a dict:
#   {summary, status, evidence?, citations?, claims?, corroboration?, answer?}
# and NEVER raises (a raised exception is caught by the runner → status "error").
# ---------------------------------------------------------------------------
def _spec_research(goal):
    """Retrieve grounded structured rate facts + FTS passages for the goal → an
    evidence bundle the Writer can synthesize from. Deterministic; no LLM."""
    con = db.connect()
    try:
        # A multi-country goal ("compare Ireland and Germany…") needs facts for EVERY
        # country named, not just the first — otherwise the Writer synthesizes from a
        # one-country evidence pool and "can't find" the others. Text-order, capped at 3.
        countries = []
        try:
            countries = _countries_in(con, goal)[:3]
        except Exception:
            countries = []
        if not countries:
            try:
                c = retrieval.detect_country(con, goal)
                if c:
                    countries = [c]
            except Exception:
                countries = []
        country = countries[0] if countries else None
        fact_lines, citations = [], []
        seen_cite = set()
        per_country_cap = 14 if len(countries) <= 1 else max(6, 18 // len(countries))
        for c in countries:
            facts = retrieval.structured_facts(con, c)
            n_this = 0
            for fk, info in facts.items():
                label = info.get("label", fk)
                for v in info.get("values", []):
                    val = v.get("value")
                    fam = v.get("family") or v.get("source_slug") or ""
                    if val is None or str(val).strip() == "":
                        continue
                    tag = f" [{fam}]" if fam else ""
                    if n_this < per_country_cap:
                        fact_lines.append(f"{c['name']} — {label}: {val}{tag}")
                        n_this += 1
                    url = retrieval.safe_url(v.get("url"))
                    ckey = (fam, url or "")
                    if url and ckey not in seen_cite and len(citations) < _MAX_CITATIONS:
                        seen_cite.add(ckey)
                        citations.append({"family": fam,
                                          "title": v.get("locator") or f"{fam} — {c['name']}",
                                          "url": url})

        passages = []
        try:
            hits = retrieval.fts_search(con, goal, limit=6)
        except Exception:
            hits = []
        for p in hits:
            snip = (p.get("snippet") or "").strip()
            fam = p.get("family") or p.get("source_slug") or ""
            if snip:
                head = f"[{fam}] {p.get('country') or ''} {p.get('section') or ''}".strip()
                passages.append(f"{head}: {snip}")
            url = retrieval.safe_url(p.get("url"))
            if url and len(citations) < _MAX_CITATIONS and not any(c["url"] == url for c in citations):
                citations.append({"family": fam, "title": p.get("title") or fam, "url": url})

        parts = []
        if countries and fact_lines:
            names = ", ".join(c["name"] for c in countries)
            parts.append(f"STRUCTURED FACTS — {names}:\n" + "\n".join(fact_lines))
        if passages:
            parts.append("SOURCE PASSAGES:\n" + "\n".join(passages[:6]))
        evidence = "\n\n".join(parts).strip()

        where = ", ".join(c["name"] for c in countries) if countries else "the topic"
        n = len(fact_lines)
        summary = (f"Pulled {n} grounded fact{'s' if n != 1 else ''} and "
                   f"{len(passages)} passage{'s' if len(passages) != 1 else ''} for {where}.")
        if not evidence:
            summary = "No grounded facts or passages found for this goal in your sources."
        return {"summary": summary, "status": "done", "evidence": evidence,
                "citations": citations, "country": country["name"] if country else None}
    finally:
        try:
            con.close()
        except Exception:
            pass


def _spec_corroboration(goal):
    """Run the strict grounded corroboration engine (deterministic — gemini=None) to
    get verified/single-source claims, a fallback answer, and citations."""
    con = db.connect()
    try:
        res = corroborate.assess(con, goal, gemini=None, memo_gen=None)
        corr = res.get("corroboration") or {}
        verified = corr.get("verified_claims", 0)
        total = corr.get("total_claims", 0)
        fams = corr.get("family_count", 0)
        # Citations from the corroborated claims (guarded urls, de-duped).
        citations, seen = [], set()
        for c in res.get("claims", []):
            for ci in c.get("citations", []):
                url = retrieval.safe_url(ci.get("url"))
                fam = ci.get("source") or ""
                key = (fam, url or "")
                if url and key not in seen and len(citations) < _MAX_CITATIONS:
                    seen.add(key)
                    citations.append({"family": fam,
                                      "title": ci.get("locator") or fam, "url": url})
        if res.get("not_found"):
            summary = "Nothing grounded matched — the sources don't cover this."
        else:
            summary = (f"{verified}/{total} claim{'s' if total != 1 else ''} corroborated "
                       f"across {fams} independent source famil{'ies' if fams != 1 else 'y'}.")
        return {"summary": summary, "status": "done",
                "answer": res.get("answer"), "citations": citations,
                "corroboration": corr, "claims": res.get("claims", []),
                "not_found": bool(res.get("not_found")),
                "evidence": _claims_evidence(res.get("claims", []))}
    finally:
        try:
            con.close()
        except Exception:
            pass


def _claims_evidence(claims):
    """Compact grounded claim lines for the Writer's evidence pool."""
    lines = []
    for c in claims[:10]:
        fams = ", ".join(c.get("source_families") or []) or "—"
        lines.append(f"- {c.get('text', '')} [{fams}; {c.get('status', '')}]")
    return ("CORROBORATED CLAIMS:\n" + "\n".join(lines)) if lines else ""


def _spec_treaty(goal):
    """Resolve the treaty withholding corridor named in the goal — PRIMARY (IRS Table 1)
    when the U.S. is the payer, plus the PwC-parsed secondary table. Deterministic."""
    con = db.connect()
    try:
        countries = _countries_in(con, goal)
        if len(countries) < 2:
            return {"summary": "No two-country corridor named — treaty lookup skipped.",
                    "status": "skipped"}
        payer, partner = _corridor_pair(goal, countries)
        lines, citations = [], []
        try:
            t = treaties.lookup(con, payer["iso2"], partner["iso2"]) or {}
        except Exception:
            t = {}
        for fld, lbl in (("dividends", "dividends"), ("interest", "interest"),
                         ("royalties", "royalties")):
            irs = None
            if payer["iso2"] == "US":
                try:
                    irs = primary.lookup_treaty(con, payer["iso2"], partner["iso2"], fld)
                except Exception:
                    irs = None
            pwc_val = (t.get(fld) or "").strip() if t else ""
            if irs:
                art = f" (Art. {irs['article']})" if irs.get("article") else ""
                lines.append(f"Treaty WHT on {lbl} {payer['name']}→{partner['name']}: "
                             f"{irs['rate']}{art} [IRS, primary].")
                url = retrieval.safe_url(irs.get("official_url"))
                if url and not any(c["url"] == url for c in citations):
                    citations.append({"family": "IRS", "title": f"IRS Table 1 — {lbl}", "url": url})
            elif pwc_val:
                lines.append(f"Treaty WHT on {lbl} {payer['name']}→{partner['name']}: "
                             f"{pwc_val} [PwC].")
        if not lines:
            return {"summary": (f"No treaty WHT rows for {payer['name']}→{partner['name']} "
                                "in your sources."),
                    "status": "done", "evidence": ""}
        summary = (f"Resolved {len(lines)} treaty WHT rate"
                   f"{'s' if len(lines) != 1 else ''} for {payer['name']}→{partner['name']}.")
        return {"summary": summary, "status": "done",
                "evidence": "TREATY CORRIDOR:\n" + "\n".join(lines),
                "citations": citations}
    finally:
        try:
            con.close()
        except Exception:
            pass


def _spec_scenario(goal):
    """Model the corridor as a one-leg cross-border flow via scenario.compose (statutory
    vs treaty, cited). Deterministic and grounded; no amount is invented."""
    con = db.connect()
    try:
        countries = _countries_in(con, goal)
        if len(countries) < 2:
            return {"summary": "No cross-border structure named — scenario modelling skipped.",
                    "status": "skipped"}
        payer, partner = _corridor_pair(goal, countries)
        itype = _flow_type(goal)
        flow = {"from_iso": payer["iso2"], "to_iso": partner["iso2"], "type": itype, "amount": None}
        res = scenario.compose(con, [flow])
        legs = res.get("legs") or []
        if not legs or res.get("not_grounded"):
            return {"summary": (f"Couldn't ground a {itype} leg for "
                                f"{payer['name']}→{partner['name']} in your sources."),
                    "status": "done", "evidence": ""}
        leg = legs[0]
        rate = leg.get("applicable_rate")
        basis = leg.get("basis", "")
        rate_txt = f"{rate:g}%" if rate is not None else "n/a"
        summary = (f"Modelled {payer['name']}→{partner['name']} ({itype}): "
                   f"{rate_txt} via {basis}.")
        ev = res.get("summary") or ""
        return {"summary": summary, "status": "done",
                "evidence": ("SCENARIO ANALYSIS:\n" + ev) if ev else "",
                "scenario": {"summary": ev, "risks": res.get("risks", [])}}
    finally:
        try:
            con.close()
        except Exception:
            pass


_FLOW_TYPE_RE = [
    (re.compile(r"\broyalt", re.I), "royalties"),
    (re.compile(r"\binterest\b", re.I), "interest"),
    (re.compile(r"\bdividend", re.I), "dividends"),
]


def _flow_type(goal):
    for rx, t in _FLOW_TYPE_RE:
        if rx.search(goal or ""):
            return t
    return "dividends"


def _spec_news(goal):
    """Deterministic ranked news digest (digest.digest with ctx=None → mock scoring)
    narrowed to a country named in the goal when possible."""
    con = db.connect()
    try:
        country = None
        try:
            c = retrieval.detect_country(con, goal)
            country = c["name"] if c else None
        except Exception:
            country = None
    finally:
        try:
            con.close()
        except Exception:
            pass
    try:
        d = digest.digest(None, window="30d", country=country)
    except Exception:
        return {"summary": "News digest unavailable.", "status": "error", "evidence": ""}
    highlights = d.get("highlights") or []
    lines, citations = [], []
    for h in highlights[:4]:
        title = (h.get("title") or "").strip()
        src = (h.get("source") or "").strip()
        if title:
            lines.append(f"- {title}" + (f" ({src})" if src else ""))
        url = retrieval.safe_url(h.get("url"))
        if url and len(citations) < 4 and not any(c["url"] == url for c in citations):
            citations.append({"family": src or "Feed", "title": title or src or "News", "url": url})
    if not lines:
        return {"summary": "No recent developments matched this goal.",
                "status": "done", "evidence": ""}
    summary = f"Surfaced {len(lines)} recent development{'s' if len(lines) != 1 else ''}."
    return {"summary": summary, "status": "done",
            "evidence": "RECENT NEWS:\n" + "\n".join(lines), "citations": citations}


_RUNNERS = {
    "research": _spec_research,
    "corroboration": _spec_corroboration,
    "treaty": _spec_treaty,
    "scenario": _spec_scenario,
    "news": _spec_news,
}


# ---------------------------------------------------------------------------
# Concurrent runner — each deterministic specialist on its own thread + its own
# db connection; each timed in ms; a raised exception → status "error".
# ---------------------------------------------------------------------------
def _run_specialist(name, goal):
    start = time.time()
    try:
        out = _RUNNERS[name](goal) or {}
    except Exception as e:
        out = {"summary": f"Specialist failed: {type(e).__name__}.", "status": "error"}
    ms = int(round((time.time() - start) * 1000))
    agent = {
        "name": name,
        "role": _ROLE.get(name, ""),
        "kind": _KIND.get(name, "deterministic"),
        "status": out.get("status", "done"),
        "summary": out.get("summary", ""),
        "ms": ms,
    }
    return agent, out


# ---------------------------------------------------------------------------
# Vision specialist (only when an image is present) — the one per-specialist LLM
# user, via the already-mock-safe assistant.decode_image.
# ---------------------------------------------------------------------------
def _run_vision(ctx, goal, image, level, profile_ctx):
    start = time.time()
    out = {}
    status, summary = "done", ""
    try:
        vres = assistant.decode_image(ctx, image, question=goal or None, page="orchestrate",
                                      level=level, profile_ctx=profile_ctx)
        decoded = (vres.get("decoded") or "").strip()
        vmode = vres.get("mode", "mock")
        if vmode == "mock":
            summary = "No vision key configured — image not auto-read."
        else:
            head = " ".join(decoded.split())[:100]
            summary = f"Read the image: {head}" if head else "Read the uploaded image."
        cites = []
        for c in (vres.get("citations") or []):
            url = retrieval.safe_url(c.get("url"))
            if url:
                cites.append({"family": c.get("family", ""), "title": c.get("title", ""), "url": url})
        out = {"evidence": ("IMAGE (read from the upload):\n" + decoded) if decoded else "",
               "citations": cites, "vision": vres}
    except Exception as e:
        status = "error"
        summary = f"Vision read failed: {type(e).__name__}."
    ms = int(round((time.time() - start) * 1000))
    agent = {
        "name": "vision", "role": _ROLE["vision"], "kind": _KIND["vision"],
        "status": status, "summary": summary, "ms": ms,
    }
    return agent, out


# ---------------------------------------------------------------------------
# Writer — one LLM synthesis over the pooled evidence/claims. Deterministic
# fallback = the corroboration specialist's answer.
# ---------------------------------------------------------------------------
_WRITER_SYSTEM = (
    "You are the lead editor of a team of grounded international-tax specialists writing for an ORG tax "
    "professional. The EVIDENCE below is the pooled output of your specialists — corroborated rate claims, "
    "treaty-corridor rates, a scenario analysis, source passages, and any recent news. Synthesize ONE clear, "
    "grounded answer to the GOAL using ONLY that EVIDENCE — never outside knowledge, and NEVER invent a figure, "
    "rate, source, treaty article, or date.\n"
    "Lead with the direct answer, then the nuance that matters. Tag each distinct figure once with its source "
    "family in square brackets, e.g. 12.5% [PwC]. Do not editorialise about how many sources agree — the "
    "interface shows corroboration separately. If the EVIDENCE doesn't cover the GOAL, say so plainly. Do not "
    "use markdown formatting.\n"
    "READING LEVEL: when \"plain\", short sentences with jargon expanded; when \"pro\", the normal professional "
    "register with standard abbreviations."
)


def _pool_evidence(specialist_outputs):
    """Concatenate the specialists' evidence (capped) for the Writer."""
    parts = []
    # Order: research/treaty/scenario/news/vision facts first, corroborated claims last
    # so the model anchors on the strongest grounding.
    for name in ("research", "treaty", "scenario", "news", "vision", "corroboration"):
        ev = (specialist_outputs.get(name) or {}).get("evidence")
        if ev and ev.strip():
            parts.append(ev.strip())
    return "\n\n".join(parts).strip()[:_EVIDENCE_CHARS]


def _merge_citations(specialist_outputs):
    """Merge + de-dupe citations across specialists (guarded urls). First-seen wins."""
    out, seen = [], set()
    for name in ("corroboration", "research", "treaty", "news", "vision"):
        for c in (specialist_outputs.get(name) or {}).get("citations", []) or []:
            url = retrieval.safe_url(c.get("url"))
            if not url or url in seen:
                continue
            seen.add(url)
            out.append({"family": c.get("family", ""), "title": c.get("title", ""), "url": url})
            if len(out) >= _MAX_CITATIONS:
                return out
    return out


# ---------------------------------------------------------------------------
# Orchestration entry point
# ---------------------------------------------------------------------------
def orchestrate(con, ctx, goal, image=None, level="pro", profile_ctx=""):
    """Run the multi-agent team for a goal and return the collaborated result.

    con        = a caller-provided sqlite connection (kept for signature/parity; the
                 concurrent specialists open their OWN connections — sqlite conns are
                 NOT thread-shareable). May be None.
    ctx        = BYOK LLM context {provider,key,model} or None (→ deterministic/mock).
    goal       = the free-text goal for the team.
    image      = optional `data:image/...;base64,...` URL → adds the vision specialist.
    level      = "plain" | "pro" reading level for the Writer.
    profile_ctx= LEAN personalization line woven into the Writer/vision prompts.

    Returns {goal, mode, agents:[{name,role,kind,status,summary,ms}], answer,
    citations?, corroboration?}. mode = "live" iff the Writer LLM succeeded, "mock"
    iff no key, else "degraded". NEVER raises."""
    goal = (goal or "").strip()
    level = "plain" if str(level or "").strip().lower() == "plain" else "pro"
    has_image = bool(image and isinstance(image, str) and image.strip())

    plan = route(goal, has_image)
    pool_names = [n for n in plan if n in _POOL_SPECIALISTS]

    agents = []                 # ordered agent cards for the UI (matches `plan` order)
    outputs = {}                # name -> specialist output dict

    # --- run the deterministic specialists CONCURRENTLY (own conn per thread) ---
    if pool_names:
        try:
            with ThreadPoolExecutor(max_workers=min(len(pool_names), 5)) as ex:
                results = list(ex.map(lambda n: _run_specialist(n, goal), pool_names))
        except Exception:
            # Extreme fallback: run sequentially rather than raise.
            results = [_run_specialist(n, goal) for n in pool_names]
        for agent, out in results:
            outputs[agent["name"]] = out
            agents.append(agent)

    # --- vision specialist (sequential; needs the raw image + LLM ctx) ---
    if "vision" in plan:
        vagent, vout = _run_vision(ctx, goal, image, level, profile_ctx)
        outputs["vision"] = vout
        agents.append(vagent)

    # --- Writer: one LLM synthesis over the pooled evidence ---
    corr_out = outputs.get("corroboration") or {}
    corr = corr_out.get("corroboration")
    fallback_answer = (corr_out.get("answer") or "").strip()
    evidence = _pool_evidence(outputs)
    citations = _merge_citations(outputs)

    writer_start = time.time()
    answer = None
    if llm.available(ctx) and evidence:
        system = _WRITER_SYSTEM + f"\n\nREADING LEVEL: {level}."
        pctx = " ".join(str(profile_ctx or "").split())[:600]
        if pctx:
            system += ("\n\nABOUT THE PERSON YOU'RE HELPING (personalize tone/emphasis only; never a "
                       f"source of tax facts, never changes a figure): {pctx}")
        query = goal or "Summarize the grounded findings for this tax professional."
        try:
            answer = llm.complete(ctx, system, query, evidence, max_tokens=_WRITER_MAX_TOKENS)
        except Exception:
            answer = None
    writer_ms = int(round((time.time() - writer_start) * 1000))

    if answer and answer.strip():
        mode, final_answer, writer_status = "live", answer.strip(), "done"
        writer_summary = "Composed the final grounded answer from the team's evidence."
    else:
        final_answer = fallback_answer or _empty_answer(evidence)
        writer_status = "done"
        if not llm.available(ctx):
            mode = "mock"
            writer_summary = "No LLM key — returned the deterministic corroboration answer."
        else:
            mode = "degraded"
            writer_summary = "LLM synthesis unavailable — fell back to the deterministic answer."

    if "writer" in plan:
        agents.append({
            "name": "writer", "role": _ROLE["writer"], "kind": _KIND["writer"],
            "status": writer_status, "summary": writer_summary, "ms": writer_ms,
        })

    result = {
        "goal": goal,
        "mode": mode,
        "agents": agents,
        "answer": final_answer,
    }
    if citations:
        result["citations"] = citations
    if corr:
        result["corroboration"] = corr
    return result


def _empty_answer(evidence):
    """Last-resort answer when there is neither an LLM nor a corroboration fallback."""
    if evidence:
        return ("Your sources returned supporting material for this goal (see the specialists' "
                "findings and citations), but no single headline figure was corroborated.")
    return ("This isn't covered in your sources — the team found no grounded evidence matching "
            "this goal, so no answer is given (nothing is invented).")
