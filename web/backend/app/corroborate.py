"""Build a grounded, corroborated answer from retrieved evidence.

Policy (strict & grounded):
- A fact is VERIFIED only if >= 2 INDEPENDENT source families agree.
- 1 family  -> SINGLE_SOURCE (shown with a warning).
- 0 usable evidence -> NOT_FOUND ("not in your sources"); never guesses.
"""
import re
from collections import Counter
from .retrieval import (detect_country, structured_facts, fts_search, macro_stats,
                        full_pages_text, countries_in_text_order, FACT_LABELS)
from .families import DERIVED, EXCLUDED, any_primary


def _status(n_families):
    return "verified" if n_families >= 2 else ("single_source" if n_families == 1 else "unverified")


def _claim_status(n_agreeing, primary_backed=False):
    """Verified when a PRIMARY authority backs the fact (>=1 primary family) OR >=2
    independent secondary families agree; single_source for exactly one; else unverified.
    A primary source (e.g. the IRS's own treaty table) is authoritative on its own —
    so it earns 'Verified', not just 'Corroborated'."""
    if primary_backed or n_agreeing >= 2:
        return "verified"
    return "single_source" if n_agreeing == 1 else "unverified"


def _section_status(section_families, verified_families):
    """Ground a memo section's confidence in the 2-source rule: count how many of the
    section's source_families back at least one VERIFIED claim. >=2 -> high, 1 -> medium,
    0 -> low."""
    n = len(set(section_families) & set(verified_families))
    return "high" if n >= 2 else ("medium" if n == 1 else "low")


def _confidence_overall(corroboration):
    """Deterministic overall confidence from the verified/total claim ratio — NOT from
    the LLM. >=0.67 (or all claims verified, with claims) -> high; >0 -> medium; else low."""
    total = corroboration.get("total_claims", 0)
    verified = corroboration.get("verified_claims", 0)
    if not total:
        return "low"
    if verified == total or verified / total >= 0.67:
        return "high"
    return "medium" if verified > 0 else "low"


# Confidence ordering so we can clamp a section DOWN to the grounded ceiling.
_CONF_RANK = {"low": 0, "medium": 1, "high": 2}
_CONF_VALS = ("low", "medium", "high")   # index mirrors _CONF_RANK values


def _countries_in(con, query):
    """All jurisdictions named in the query, ORDERED BY POSITION IN THE TEXT (for
    pairwise treaty lookups — the first named country is the payer, the second the
    partner). Delegates to the shared retrieval helper so every corridor caller
    (treaty / scenario / compare) resolves direction the same way."""
    return countries_in_text_order(con, query)


# Currency by country ISO-2 (payer's country). Default USD.
_CURRENCY = {"US": "USD", "GB": "GBP", "IE": "EUR", "DE": "EUR", "FR": "EUR",
             "NL": "EUR", "SG": "SGD", "AE": "AED", "JP": "JPY", "CH": "CHF"}
_SYMBOL = {"USD": "$", "EUR": "€", "GBP": "£"}


def _currency_for(iso):
    return _CURRENCY.get((iso or "").upper(), "USD")


def _money(amount, currency):
    """Format an amount with the right symbol ('$1,000,000') or 'CODE 1,000,000'."""
    sym = _SYMBOL.get(currency)
    return f"{sym}{amount:,}" if sym else f"{currency} {amount:,}"


def _first_rate(text):
    """Parse the first numeric rate from a claim/value string. Handles '12.5',
    ranges like '5/0' (takes the first), and trailing values. Returns float|None."""
    m = re.search(r"\d+(?:\.\d+)?", text or "")
    return float(m.group(0)) if m else None


def _rate_str(rate):
    """Human rate for prose: '12.5' stays, '5.0' → '5'."""
    return str(int(rate)) if float(rate).is_integer() else str(rate)


# GROUNDING BACKSTOP: a model-written answer may only state % rates and treaty-article
# citations that appear in the EVIDENCE it was given. Anything else is a fabrication
# (e.g. the multi-turn "0% under Art. 12(3)" hallucination) and the whole answer is
# discarded in favour of the deterministic grounded fallback.
_PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*(?:%|percent\b)", re.I)
_ART_RE = re.compile(r"\bart(?:icle)?\.?\s*(\d+[a-z]?(?:\(\d+\))?(?:\s*-\s*\(?\d+\)?)?)", re.I)
_NUM_RE = re.compile(r"\d+(?:\.\d+)?")


def _ungrounded_output(answer, evidence):
    """True when `answer` (LLM output) states a percentage rate or an 'Art. N' treaty
    citation that the grounded `evidence` does not contain. Rates compare canonically
    (10 == 10.0 == 10%); an article matches if its token appears anywhere in the
    evidence (whitespace-insensitive, so 'Art. 12(1)-(6)' backs 'Art. 12')."""
    ev = evidence or ""
    ev_nums = {_rate_str(float(n)) for n in _NUM_RE.findall(ev)}
    for m in _PCT_RE.finditer(answer or ""):
        if _rate_str(float(m.group(1))) not in ev_nums:
            return True
    ev_squashed = re.sub(r"\s+", "", ev.lower())
    for m in _ART_RE.finditer(answer or ""):
        art = re.sub(r"\s+", "", m.group(1).lower())
        if art not in ev_squashed:
            return True
    return False


def _norm_val(s):
    """Normalize a fact value for CORROBORATION comparison. Returns a canonical token,
    or None when the value cannot safely corroborate anything:
      - 'NA'/'N/A'/'-'/empty            -> None  (a non-answer can't agree with a number)
      - a clean single rate '12.5'/'12.5%' -> canonical numeric string  (so 12.5 == 12.50%)
      - a bracket/range like '0/5/10'   -> None  (which sub-rate? not safely comparable)
      - other text 'Worldwide'          -> case/space-normalized string  (text facts still agree)
    This stops two DISAGREEING sources — or 'NA' rows — from inflating the corroboration
    count (previously every family present counted, even when their values differed)."""
    t = (s or "").strip()
    if not t or t.upper() in ("NA", "N/A", "N.A.", "-", "—", "NONE", "TBD"):
        return None
    low = " ".join(t.lower().split())
    # Common rate-equivalents that mean 0% — so 'Exempt' and '0%' corroborate each other
    # instead of being miscounted as a disagreement (a frequent WHT case).
    if low in ("exempt", "exemption", "nil", "no withholding", "no wht", "not taxable"):
        return "0"
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*%?", t.replace(",", ""))  # tolerate thousands separators
    if m:
        return _rate_str(float(m.group(1)))
    if "/" in t:
        return None
    return low


# Jurisdiction-miss detection: a figure-seeking question that NAMES a place we don't
# cover (real-but-uncovered or fictional) must REFUSE — not answer from generic
# keyword-matched passages about other countries. (Caught by the eval harness.)
_FIGURE_RE = re.compile(r"\b(rate|rates|vat|gst|withholding|wht|cit|capital gains|"
                        r"dividend|royalt|interest)\b", re.I)
_PLACE_RE = re.compile(r"\b(?:in|on|for|within|from|to|of)\s+(?:the\s+)?"
                       r"([A-Z][A-Za-z.\-]+(?:\s+[A-Z][A-Za-z.\-]+){0,2})")
_NON_PLACE = {"oecd", "imf", "un", "eu", "united nations", "world bank", "european union",
              "g7", "g20", "beps", "gaar", "pillar", "pillar two", "oecd model", "model", "ec"}

# Follow-up corridor topics: a rate-type word that makes a bare follow-up ("what about
# royalties?") inherit the treaty corridor (payer→partner) from earlier conversation turns.
_TREATY_TOPIC_RE = re.compile(r"\b(dividend|royalt|interest|withholding|wht|treaty)", re.I)


def _names_unknown_jurisdiction(con, query, country):
    """True when no country resolved but the (figure-seeking) query names a place we don't
    cover — so we REFUSE rather than answer from unrelated passages. Conceptual questions
    (no figure keyword, or no 'in <Place>') are unaffected and still answer normally."""
    if country is not None:
        return False
    q = query or ""
    if not _FIGURE_RE.search(q):
        return False
    for m in _PLACE_RE.finditer(q):
        phrase = m.group(1).strip().rstrip("?.,")
        if phrase.lower() in _NON_PLACE or detect_country(con, phrase):
            continue
        return True   # a jurisdiction was named that we don't cover
    return False


def assess(con, query, gemini=None, explain=False, history=None, memo_gen=None, treaty_pair=None):
    # treaty_pair=(payer_country, partner_country) forces the pairwise treaty block to use
    # an EXPLICIT direction (e.g. from /api/treaty's src/dst) instead of fuzzy detection.
    country = detect_country(con, query)
    # Follow-up carry-over: if this turn names no country (e.g. "what about VAT?"),
    # inherit the most recent country from earlier user turns in the conversation.
    inherited_country = False
    if country is None and history:
        for turn in reversed(history):
            if turn.get("role") != "user":
                continue
            prev = detect_country(con, turn.get("content") or "")
            if prev:
                country = prev
                inherited_country = True
                break
    # Corridor carry-over: a rate-type follow-up ("what about royalties?") that doesn't
    # name two jurisdictions inherits the treaty corridor from the most recent prior
    # turn (question OR answer) that did — so the pairwise treaty block below retrieves
    # the SAME corridor's claims instead of leaving the LLM to fill the gap.
    inherited_pair = None
    if (treaty_pair is None and history and _TREATY_TOPIC_RE.search(query or "")
            and len(_countries_in(con, query)) < 2):
        for turn in reversed(history):
            named = _countries_in(con, turn.get("content") or "")
            if len(named) >= 2:
                inherited_pair = (named[0], named[1])
                break
        if inherited_pair:
            treaty_pair = inherited_pair
            if country is None:
                country = inherited_pair[0]
    # Retrieval must SEE the inherited context: expand the FTS query with the corridor /
    # country the conversation is about, so a bare follow-up pulls the right passages.
    retrieval_query = query
    if inherited_pair:
        retrieval_query = f"{inherited_pair[0]['name']} {inherited_pair[1]['name']} {query}"
    elif inherited_country:
        retrieval_query = f"{country['name']} {query}"
    # Aggregate + conceptual paths. An aggregate query ("which countries have CIT
    # below 15%?") screens the KB deterministically — the chat equivalent of the
    # Explore tab. A conceptual query with no jurisdiction ("how does Pillar Two
    # work?") answers from the OECD GloBE facts + glossary instead of shrugging at
    # keyword passages. Both never raise; both fall through cleanly when absent.
    agg_spec, concept, definition = None, None, None
    if treaty_pair is None:
        try:
            from . import aggregate as _aggregate
            agg_spec = _aggregate.detect(query)
            # A rates/globe screen is a NO-jurisdiction question; if the query names
            # a country it means something more specific (corridor/domestic) — stand
            # down. The US-treaty-partner list legitimately names the US.
            if agg_spec and agg_spec["kind"] != "us_treaty" and _countries_in(con, query):
                agg_spec = None
        except Exception:
            agg_spec = None
    if country is None and agg_spec is None:
        try:
            from . import concepts as _concepts
            concept = _concepts.detect(query)
        except Exception:
            concept = None
        if concept:
            # Retrieval must see the concept's canonical tokens, not just the prose.
            retrieval_query = f"{concept['tokens']} {query}"
    facts = structured_facts(con, country)
    text_hits = fts_search(con, retrieval_query, limit=12)
    macros = macro_stats(con, country)

    claims = []
    families_used = set()

    # --- structured rate claims (deterministic, cross-source) ---
    for fk, info in facts.items():
        if not info["values"]:
            continue
        # Dedup citations by (family, value) so e.g. 67 identical EY "0.0" rows collapse to one.
        seen, uniq = set(), []
        for v in info["values"]:
            k = (v["family"], v["value"])
            if k in seen:
                continue
            seen.add(k)
            uniq.append(v)
        fams_all = sorted({v["family"] for v in uniq if v["family"]})
        # Corroboration INTEGRITY: only families that AGREE on a comparable value count.
        # Previously len(all families present) was used, so two sources that DISAGREED —
        # or an "NA" row — still read "verified". Normalize, then count agreement.
        comparable = [(n, v) for v in uniq for n in (_norm_val(v["value"]),) if n is not None]
        if comparable:
            consensus_norm = Counter(n for n, _ in comparable).most_common(1)[0][0]
            agreeing = sorted({v["family"] for n, v in comparable
                               if n == consensus_norm and v["family"]})
            consensus = next(v["value"] for n, v in comparable if n == consensus_norm)
        else:
            agreeing, consensus = [], uniq[0]["value"]   # show it, but it cannot corroborate
        # Only corroborating families count toward "sources consulted" / family_count —
        # NA-only or disagreeing families don't inflate the headline trust metric.
        families_used.update(agreeing or fams_all)
        _fams = agreeing or fams_all
        claims.append({
            "text": f"{info['label']} — {country['name']}: {consensus}",
            "fact_key": fk,
            "status": _claim_status(len(agreeing), any_primary(agreeing)),
            "source_families": _fams,
            # Number of AGREEING independent source families — lets the frontend render
            # "Corroborated — N sources" (audit blocker #4) without recounting.
            "families_count": len(_fams),
            "primary_backed": any_primary(agreeing),
            "citations": [{
                "source": v["family"], "source_slug": v["source_slug"],
                "locator": v["locator"], "url": v["url"],
                "snippet": (v["note"] or "")[:240], "value": v["value"],
            } for v in uniq],
        })

    # --- pairwise tax-treaty claims (when the query names a second country) ---
    # Merges the PwC summary table with the PRIMARY source (IRS Table 1, U.S. as payer):
    # when a primary authority backs the rate the claim earns a genuine "Verified" and
    # carries the treaty ARTICLE + ownership conditions.
    if country or treaty_pair:
        try:
            from . import treaties, primary as primary_src
            if treaty_pair:
                payer_c, p = treaty_pair          # explicit direction (from /api/treaty)
            else:
                # Direction follows the ORDER THE COUNTRIES APPEAR IN THE TEXT: the first
                # named jurisdiction is the payer, the second the partner. Using
                # detect_country() (longest-name) as payer here silently inverted the
                # corridor (WHT rates differ by direction) — audit blocker #2.
                _named = _countries_in(con, query)
                payer_c, p = (_named[0], _named[1]) if len(_named) >= 2 else (None, None)
            if payer_c and p:
                payer_iso = payer_c["iso2"]
                t = treaties.lookup(con, payer_iso, p["iso2"]) or {}
                o = treaties.oecd_lookup(con, payer_iso, p["iso2"]) or {}
                for fld, lbl in (("dividends", "Treaty WHT on dividends"),
                                 ("interest", "Treaty WHT on interest"),
                                 ("royalties", "Treaty WHT on royalties")):
                    # PRIMARY (only meaningful when the U.S. is the source/payer country).
                    irs = primary_src.lookup_treaty(con, payer_iso, p["iso2"], fld) if payer_iso == "US" else None
                    pwc_val = (t.get(fld) or "").strip()
                    oecd_val = (o.get(fld) or "").strip()
                    if not irs and not pwc_val:
                        continue
                    cites, fams, headline = [], [], None
                    if irs:
                        fams.append("IRS")
                        headline = irs["rate"]
                        art = f" (Art. {irs['article']})" if irs.get("article") else ""
                        cites.append({
                            "source": "IRS", "source_slug": "irs-treaty-tables",
                            "locator": f"IRS Table 1 — {lbl}{art}",
                            "url": irs.get("official_url"),
                            "snippet": ((irs.get("condition") or "") + " " + (irs.get("snippet") or "")).strip()[:320],
                            "value": irs["rate"],
                        })
                    if pwc_val:
                        fams.append("PwC")
                        if headline is None:
                            headline = pwc_val
                        cites.append({"source": "PwC", "source_slug": "pwc-tax-summaries",
                                      "locator": f"PwC treaty WHT table — {payer_c['name']}",
                                      "url": None, "snippet": "", "value": pwc_val})
                    n_agreeing = 2 if (irs and pwc_val
                                       and _norm_val(irs["rate"]) == _norm_val(pwc_val)) else 1
                    # OECD (independent statistical family) corroborates ONLY when it agrees
                    # with the headline. Dividends often differ by design — OECD reports the
                    # substantial-holding (participation) rate, PwC/IRS the portfolio rate —
                    # and a disagreeing or non-comparable value must never lift the count.
                    head_norm = _norm_val(headline)
                    if oecd_val and head_norm is not None and _norm_val(oecd_val) == head_norm:
                        fams.append("OECD")
                        n_agreeing += 1
                        cites.append({"source": "OECD", "source_slug": "oecd",
                                      "locator": ("OECD Corporate Tax Statistics — treaty WHT "
                                                  f"rates ({o.get('year')})"),
                                      "url": treaties.OECD_WHT_URL, "snippet": "",
                                      "value": oecd_val})
                    primary_backed = bool(irs)
                    art_txt = f", Art. {irs['article']}" if irs and irs.get("article") else ""
                    families_used.update(fams)
                    claims.append({
                        "text": f"{lbl} — {payer_c['name']} → {p['name']}: {headline}{art_txt}",
                        "fact_key": f"TREATY_{fld}",
                        "status": _claim_status(n_agreeing, primary_backed),
                        "source_families": fams, "families_count": len(fams),
                        "primary_backed": primary_backed,
                        "citations": cites,
                    })
        except Exception:
            pass

    # --- aggregate screens + concept facts (deterministic, coverage-honest) ---
    if agg_spec:
        for c in _aggregate.claims(con, agg_spec):
            families_used.update(c["source_families"])
            claims.append(c)
    if concept:
        built = _concepts.build(con, concept)
        for c in built["claims"]:
            families_used.update(c["source_families"])
            claims.append(c)
        definition = built["definition"]

    # sort: aggregate screens first (they ARE the asked question when present),
    # then verified, then by family count
    claims.sort(key=lambda c: (not (c.get("fact_key") or "").startswith("AGG_"),
                               c["status"] != "verified", -len(c["source_families"])))

    # --- double-check (QC): attach a caution flag to every claim ---
    try:
        from . import qc
        iso = country["iso2"] if country else None
        for c in claims:
            c["qc"] = qc.evaluate(con, iso, c["fact_key"],
                                  [{"family": ci["source"], "value": ci["value"],
                                    "locator": ci.get("locator")} for ci in c["citations"]])
    except Exception:
        pass

    # --- supporting passages (independent families only, dedup) ---
    passages, seen = [], set()
    for h in text_hits:
        if h["derived"] or not h["family"] or h["source_slug"] in EXCLUDED:
            continue
        key = (h["family"], h["section"])
        if key in seen:
            continue
        seen.add(key)
        families_used.add(h["family"])
        passages.append(h)
    passages = passages[:8]

    # Refuse when there's nothing grounded, OR when a figure question named a place we
    # don't cover (don't pass off unrelated keyword-matched passages as an answer).
    not_found = not claims and (not passages or _names_unknown_jurisdiction(con, query, country))
    text_families = sorted({p["family"] for p in passages})

    # Structured worked example (grounded in the corroborated rate claims) — built
    # once and reused both for the API field and the mock "explain" narrative.
    worked = _worked_example(claims, country)

    # Base evidence string — built at most once, shared by the live answer and the memo.
    ev = None if not_found else _evidence_text(country, claims, passages, macros, definition)

    # --- narrative answer ---
    mock_fn = (lambda c, cl, p: _mock_explain(c, cl, p, worked)) if explain else _mock_answer
    mode = "mock"
    # 'degraded' = the LLM was configured and we TRIED it, but the call failed (e.g. quota
    # 429) so we silently fell back to a deterministic answer. The UI must surface this —
    # previously the app served stubs while /health still claimed "live".
    degraded = False
    if not_found:
        answer = ("This isn't covered in your sources. The knowledge base has no "
                  "PwC/EY/OECD/IMF/World Bank evidence matching this query, so no answer is given "
                  "(the assistant never guesses).")
    elif gemini is not None:
        gemini_ev = ev
        if explain:   # feed the FULL source text so the explanation can be thorough
            gemini_ev = ev + "\n\n=== FULL SOURCE TEXT (cite [Family]; use for an exhaustive answer) ===\n" + full_pages_text(con, query, country)
        g = gemini(query, gemini_ev, history=history)
        # INVARIANT: a live answer may only state rates / treaty articles present in
        # the grounded evidence. An un-backed figure means the model guessed — discard
        # the whole answer and fall back to the deterministic grounded one.
        if g and not _ungrounded_output(g, gemini_ev):
            mode, answer = "live", g
        else:
            answer = mock_fn(country, claims, passages)
            degraded = True   # tried the LLM, it failed -> honest "LLM DOWN" signal
    else:
        answer = mock_fn(country, claims, passages)

    # Deterministic answers lead with the glossary definition for conceptual queries
    # (the live path already has it in the evidence, so the LLM weaves it in itself).
    if definition and not not_found and mode != "live":
        answer = definition + "\n\n" + answer

    verified = [c for c in claims if c["status"] == "verified"]
    corroboration = {
        "verified_claims": len(verified),
        "total_claims": len(claims),
        "families_used": sorted(families_used),
        "family_count": len(families_used),
        # True only if a PRIMARY tax-law authority backs a claim (none ingested yet),
        # so the UI can reserve a genuine "Verified" badge and otherwise say "Corroborated".
        "primary_backed": any(c.get("primary_backed") for c in claims),
    }

    # --- professional-reasoning memo (live only; rides inside res, falls back to `answer`) ---
    memo = None
    if not not_found and memo_gen is not None:
        memo = memo_gen(query, ev, history=history)   # reuse the base evidence built above
        if memo:
            # Families that back at least one VERIFIED claim — the ceiling on confidence.
            verified_families = set()
            for c in verified:
                verified_families.update(c.get("source_families") or [])
            allowed_families = set(corroboration["families_used"])
            clean_sections = []
            for s in memo.get("sections", []):
                # Normalize families to the subset actually present in the corroboration set.
                fams = [f for f in s.get("source_families", []) if f in allowed_families]
                # Clamp confidence DOWN to what the verified grounding supports — the
                # result is always a valid {low,medium,high}, never the model's raw value.
                grounded = _section_status(fams, verified_families)
                proposed = s.get("confidence", "low")
                conf = _CONF_VALS[min(_CONF_RANK.get(grounded, 0), _CONF_RANK.get(proposed, 0))]
                # Treaty analysis is built from summary rate cells with NO article /
                # ownership / holding-period / LOB conditions encoded — never let it
                # imply more than "thinly sourced", regardless of corroboration count.
                if s.get("kind") == "treaty_analysis":
                    conf = "low"
                if not (s.get("body") or "").strip():   # drop empty/insufficient sections
                    continue
                clean_sections.append({
                    "kind": s["kind"], "heading": s.get("heading") or "",
                    "body": s["body"], "confidence": conf, "source_families": fams,
                })
            if clean_sections:
                memo = {
                    "summary": memo.get("summary") or "",
                    "confidence_overall": _confidence_overall(corroboration),
                    "sections": clean_sections,
                }
            else:
                memo = None

    return {
        "query": query,
        "mode": mode,
        "degraded": degraded,
        "country": country["name"] if country else None,
        "answer": answer,
        "not_found": not_found,
        "worked_example": worked,
        "claims": claims,
        "passages": [{
            "source": p["family"], "source_slug": p["source_slug"], "page_id": p["page_id"],
            "country": p["country"], "section": p["section"], "title": p["title"],
            "url": p["url"], "snippet": p["snippet"],
        } for p in passages],
        "macro_context": macros,
        "corroboration": corroboration,
        "memo": memo,
    }


def _mock_answer(country, claims, passages):
    lines = []
    if claims:
        lines.append(f"Here is what your sources report for {country['name'] if country else 'this query'}:")
        for c in claims[:8]:
            badge = {"verified": "✓ Corroborated", "single_source": "⚠ Single source",
                     "unverified": "• Unconfirmed"}[c["status"]]
            fams = ", ".join(c["source_families"]) or "—"
            lines.append(f"- {c['text']}  [{badge} — {fams}]")
        lines.append("")
        lines.append("Every figure above is grounded in the cited sources — expand a claim to see the exact "
                     "source page. These figures are corroborated across independent secondary sources, "
                     "not verified against primary law. Supporting passages are listed below.")
    elif passages:
        fams = ", ".join(sorted({p["family"] for p in passages}))
        lines.append(f"Your sources ({fams}) discuss this topic. See the supporting passages below for the "
                     "exact text and source pages — no single headline figure was extracted for this query.")
    # (The UI shows the demo / 'LLM down' banner separately — don't duplicate it in the prose.)
    return "\n".join(lines)


# Wording per fact key for the worked-example narrative ("pays about … of X").
_WE_VERB = {
    "CIT": ("of taxable profit", "of corporate income tax"),
    "VAT_GST": ("of taxable sales", "of VAT / GST"),
    "PIT_top": ("of taxable income", "of personal income tax (top rate)"),
}


def _worked_example(claims, country):
    """Build a structured WorkedExample dict from the best corroborated rate claim
    (CIT → VAT_GST → PIT_top). Returns None if no usable numeric rate exists.
    NEVER invents a rate — only computes from an already-corroborated claim."""
    claim = None
    for fk in ("CIT", "VAT_GST", "PIT_top"):
        claim = next((c for c in claims if c.get("fact_key") == fk), None)
        if claim:
            break
    if not claim:
        return None
    fk = claim["fact_key"]
    # The consensus value sits after the trailing ":" in the claim text.
    rate = _first_rate(claim["text"].split(":")[-1])
    if rate is None:
        return None

    base = 1_000_000
    amount = round(base * rate / 100)
    iso = (country.get("iso2") if country else None)
    currency = _currency_for(iso)
    families = list(claim.get("source_families") or [])
    where = country["name"] if country else "this country"
    base_label, tax_label = _WE_VERB.get(fk, ("of taxable income", "of tax"))
    fam_str = ", ".join(families) if families else "your sources"
    actor = "A company with" if fk in ("CIT", "VAT_GST") else "A taxpayer with"
    narrative = (f"{actor} {_money(base, currency)} {base_label} in {where} pays about "
                 f"{_money(amount, currency)} {tax_label} at {_rate_str(rate)}% [{fam_str}].")
    return {
        "fact_key": fk,
        "label": FACT_LABELS.get(fk, fk),
        "rate": rate,
        "base": base,
        "amount": amount,
        "currency": currency,
        "families": families,
        "status": claim["status"],
        "narrative": narrative,
    }


def _mock_explain(country, claims, passages, worked=None):
    where = country["name"] if country else "this jurisdiction"
    lines = [f"How this works in {where}, drawn from your sources:"]
    for c in claims[:6]:
        badge = {"verified": "✓", "single_source": "⚠", "unverified": "•"}[c["status"]]
        fams = ", ".join(c["source_families"]) or "—"
        lines.append(f"- {badge} {c['text']}  [{fams}]")
    if worked:
        lines += ["", "Worked example — " + worked["narrative"]]
    if passages:
        lines += ["", "See the supporting passages below for the underlying rules and detail."]
    # (The UI shows the demo / 'LLM down' banner separately — don't duplicate it in the prose.)
    return "\n".join(lines)


def _evidence_text(country, claims, passages, macros, definition=None):
    parts = []
    if definition:
        parts.append(definition)
    if claims:
        parts.append("STRUCTURED FACTS (each with the source families that report it):")
        for c in claims:
            cites = "; ".join(f"{ci['source']}: {ci['value']} ({ci['locator']})" for ci in c["citations"])
            parts.append(f"- {c['text']} — reported by [{', '.join(c['source_families'])}]; {cites}")
    if passages:
        parts.append("\nPASSAGES:")
        for i, p in enumerate(passages):
            parts.append(f"[{p['family']} · {p.get('section') or ''}] {p['snippet']}")
    if macros:
        parts.append("\nMACRO CONTEXT:")
        for m in macros:
            parts.append(f"[{m['family']}] {m['indicator']}: {m['value']} ({m['year']})")
    return "\n".join(parts)
