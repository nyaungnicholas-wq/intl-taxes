"""Action agent — the 'do stuff' layer (propose → approve → execute; NEVER auto-acts).

Two plain functions (no FastAPI router — main.py wires thin endpoints that call these,
exactly like it already does for gemini / corroborate / scenario):

  plan(ctx, goal, page=None, context=None) -> {summary, mode, steps:[Step]}
      Turns a natural-language goal into an ordered list of PROPOSED steps. Each step
      names a whitelisted tool + the args we could infer from the goal. It NEVER
      fabricates args the user didn't imply — unknown args are left blank for the UI
      to fill, and admin steps are marked writes:true / requires_role:"admin".
      With a BYOK key (ctx), an LLM planner emits strict JSON that we parse + whitelist
      + coerce (mode "live"); with no key it degrades to a deterministic keyword
      planner (mode "mock").  It plans only — it changes nothing.

  act(user, tool, args) -> {tool, ok, result, error?}
      Executes ONE approved step by dispatching to the REAL, deterministic engines the
      existing endpoints use (corroborate.assess, the compare fact logic, treaty via
      assess + primary.lookup_treaty, scenario.compose, the news digest, a grounded
      memo). Because every engine is deterministic + grounded, act() WORKS with no LLM
      key — only natural-language planning degrades. Any admin_* tool enforces the
      admin role SERVER-SIDE (403 for a non-admin) and performs the same mutating op the
      admin endpoints use.

Mock-safe throughout: nothing here raises for a missing LLM key (the planner falls back
to keywords; every act engine is deterministic). It reuses llm's BYOK ctx + fencing and
the app's parametrized-SQL helpers; it never invents figures.
"""
import json
import re
from collections import Counter

from fastapi import HTTPException

from . import gemini, llm, keyctx, apikeys, auth, scenario, primary, feed
from .db import connect, connect_rw, country_index
from .retrieval import structured_facts, countries_in_text_order
from .corroborate import assess


# ---------------------------------------------------------------------------
# Tool vocabulary — the ONLY tools plan()/act() will ever emit or run.
# ---------------------------------------------------------------------------
TOOL_NAMES = (
    "ask", "compare", "treaty", "scenario", "feed_digest", "memo",
    "admin_add_source", "admin_add_user", "admin_set_model",
)
_TOOLSET = frozenset(TOOL_NAMES)

# Tools that MUTATE state — always require the admin role, server-side.
_ADMIN_TOOLS = frozenset({"admin_add_source", "admin_add_user", "admin_set_model"})

_WHT_FK = {"dividends": "WHT_dividends", "interest": "WHT_interest", "royalties": "WHT_royalties"}

# Human labels for each tool (used by the deterministic planner + as a fallback).
_TOOL_LABELS = {
    "ask": "Answer a grounded tax question",
    "compare": "Compare jurisdictions side by side",
    "treaty": "Look up a treaty withholding corridor",
    "scenario": "Model a multi-hop cross-border structure",
    "feed_digest": "Summarize the latest tax-news feed",
    "memo": "Draft a grounded professional memo",
    "admin_add_source": "Add a knowledge-base source (admin)",
    "admin_add_user": "Add a user (admin)",
    "admin_set_model": "Set the active LLM model (admin)",
}


def _iso_index():
    """ISO-2 -> country row (mirrors main.py's _ISO, rebuilt so we don't import it)."""
    return {c["iso2"]: c for c in country_index()}


def _step(id_, tool, label, args, writes=False, requires_role=None):
    s = {"id": id_, "tool": tool, "label": label, "args": args or {}, "writes": bool(writes)}
    if requires_role:
        s["requires_role"] = requires_role
    if tool in _ADMIN_TOOLS:                 # admin tools mutate → always writes + admin-gated
        s["writes"] = True
        s["requires_role"] = "admin"
    return s


# ---------------------------------------------------------------------------
# Lightweight goal parsing (used by BOTH planners to fill obvious args only —
# never to invent an argument the user didn't imply).
# ---------------------------------------------------------------------------
def _detect_countries(con, goal):
    """ISO-2 codes for every jurisdiction NAMED in the goal, ORDERED BY POSITION IN
    THE TEXT (deduped). The keyword planner fills treaty{src,dst} and the first
    scenario hop from isos[0]/isos[1], so text order (not internal DB order) is what
    keeps "from Ireland to the US" planned as IE->US instead of inverting. Delegates
    to the shared retrieval helper so all corridor callers resolve direction alike."""
    return [c["iso2"] for c in countries_in_text_order(con, goal)]


def _detect_wht_type(goal):
    g = (goal or "").lower()
    if "royalt" in g:
        return "royalties"
    if "interest" in g:
        return "interest"
    if "dividend" in g:
        return "dividends"
    return "dividends"


# ---------------------------------------------------------------------------
# Deterministic keyword planner (mode "mock") — works with ZERO LLM key.
# ---------------------------------------------------------------------------
def _keyword_plan(goal, page=None, context=None):
    g = (goal or "").strip()
    gl = g.lower()
    con = connect()
    try:
        isos = _detect_countries(con, g)
    finally:
        con.close()

    def tool_for(text):
        if "compare" in text or " vs " in text or " versus " in text:
            return "compare"
        if "treaty" in text or "withholding" in text or "wht" in text:
            return "treaty"
        if "scenario" in text or "holding" in text or "structure" in text or "conduit" in text:
            return "scenario"
        if "news" in text or "digest" in text or "headline" in text or "what's happening" in text:
            return "feed_digest"
        if "memo" in text:
            return "memo"
        if "add source" in text or "ingest" in text or "add a source" in text:
            return "admin_add_source"
        if "add user" in text or "invite" in text or "add a user" in text:
            return "admin_add_user"
        if "model" in text and ("set" in text or "switch" in text or "change" in text or "use" in text):
            return "admin_set_model"
        return "ask"

    tool = tool_for(gl)
    steps = [_build_step("s1", tool, g, isos, page)]
    summary = f"Deterministic plan: {_TOOL_LABELS.get(tool, tool)}."
    return {"summary": summary, "mode": "mock", "steps": steps}


def _build_step(sid, tool, goal, isos, page):
    """Assemble one step for `tool`, filling only the args the goal clearly implies.
    Unknown/ambiguous args are left blank ("" or []) for the UI to complete."""
    if tool == "compare":
        return _step(sid, tool, _TOOL_LABELS[tool], {"countries": isos})
    if tool == "treaty":
        src = isos[0] if len(isos) >= 1 else ""
        dst = isos[1] if len(isos) >= 2 else ""
        return _step(sid, tool, _TOOL_LABELS[tool],
                     {"src": src, "dst": dst, "type": _detect_wht_type(goal)})
    if tool == "scenario":
        # We can't safely infer a full flow chain from prose — leave flows for the UI,
        # but seed the first hop's endpoints if two countries were named.
        flows = []
        if len(isos) >= 2:
            flows = [{"from_iso": isos[0], "to_iso": isos[1],
                      "type": _detect_wht_type(goal), "amount": None}]
        return _step(sid, tool, _TOOL_LABELS[tool], {"flows": flows})
    if tool == "feed_digest":
        return _step(sid, tool, _TOOL_LABELS[tool], {"window": "7d"})
    if tool == "memo":
        return _step(sid, tool, _TOOL_LABELS[tool], {"query": goal})
    if tool == "admin_add_source":
        return _step(sid, tool, _TOOL_LABELS[tool], {"url": "", "family": ""})
    if tool == "admin_add_user":
        return _step(sid, tool, _TOOL_LABELS[tool], {"email": "", "role": "dev"})
    if tool == "admin_set_model":
        return _step(sid, tool, _TOOL_LABELS[tool], {"model": ""})
    # ask (default)
    return _step(sid, "ask", _TOOL_LABELS["ask"], {"query": goal})


# ---------------------------------------------------------------------------
# LLM planner (mode "live") — strict JSON, whitelisted + coerced.
# ---------------------------------------------------------------------------
_PLANNER_SYSTEM = (
    "You are the PLANNER for a grounded international-tax research app used by tax professionals. "
    "Turn the user's GOAL into an ordered list of steps that its existing tools can execute. "
    "You ONLY plan — you never execute anything and never state a tax figure.\n"
    "Return STRICT JSON ONLY — no markdown, no code fences, no prose before or after. The object has "
    "exactly two keys:\n"
    '  "summary": one short sentence describing the plan;\n'
    '  "steps": an array of step objects, each with: "tool" (one of '
    '"ask","compare","treaty","scenario","feed_digest","memo","admin_add_source","admin_add_user",'
    '"admin_set_model"), "label" (a short human label), and "args" (an object).\n'
    "Tool arg shapes: ask{query}; compare{countries:[ISO2]}; treaty{src:ISO2,dst:ISO2,"
    "type:'dividends'|'interest'|'royalties'}; scenario{flows:[{from_iso,to_iso,type,amount}]}; "
    "feed_digest{window:'7d'|'30d',country?,topic?}; memo{query}; admin_add_source{url,family}; "
    "admin_add_user{email,role}; admin_set_model{model}.\n"
    "NEVER fabricate an argument the user did not clearly imply — leave an unknown string arg as \"\" "
    "and an unknown list arg as []. Use ISO-2 country codes (US, IE, DE). Keep the plan minimal: one "
    "step is usually right; add more only when the goal truly needs several tools.\n"
    "Output JSON only."
)


def _coerce_steps(obj):
    """Validate the LLM's JSON: keep only whitelisted tools, coerce each step to our
    Step shape, and mark admin tools writes/requires_role. Returns [] on anything off."""
    if not isinstance(obj, dict) or not isinstance(obj.get("steps"), list):
        return None, ""
    steps = []
    for i, s in enumerate(obj["steps"], 1):
        if not isinstance(s, dict):
            continue
        tool = s.get("tool")
        if tool not in _TOOLSET:
            continue
        args = s.get("args")
        if not isinstance(args, dict):
            args = {}
        label = str(s.get("label") or _TOOL_LABELS.get(tool, tool))
        steps.append(_step(f"s{i}", tool, label, _sanitize_args(tool, args)))
    return steps, str(obj.get("summary") or "")


def _sanitize_args(tool, args):
    """Whitelist arg keys per tool and coerce types so a hallucinated arg can't leak
    through. Missing args stay blank (never invented)."""
    def s(v):
        return str(v).strip() if v is not None else ""

    if tool == "compare":
        cs = args.get("countries")
        cs = [s(x).upper() for x in cs if s(x)] if isinstance(cs, list) else []
        return {"countries": cs}
    if tool == "treaty":
        t = s(args.get("type")).lower()
        return {"src": s(args.get("src")).upper(), "dst": s(args.get("dst")).upper(),
                "type": t if t in _WHT_FK else "dividends"}
    if tool == "scenario":
        raw = args.get("flows")
        flows = []
        if isinstance(raw, list):
            for f in raw:
                if not isinstance(f, dict):
                    continue
                ft = s(f.get("type")).lower()
                amt = f.get("amount")
                try:
                    amt = float(amt) if amt not in (None, "") else None
                except Exception:
                    amt = None
                flows.append({"from_iso": s(f.get("from_iso")).upper(),
                              "to_iso": s(f.get("to_iso")).upper(),
                              "type": ft if ft in _WHT_FK else "dividends", "amount": amt})
        return {"flows": flows}
    if tool == "feed_digest":
        w = s(args.get("window")).lower()
        out = {"window": w if w in ("7d", "30d") else "7d"}
        if s(args.get("country")):
            out["country"] = s(args.get("country"))
        if s(args.get("topic")):
            out["topic"] = s(args.get("topic"))
        return out
    if tool == "memo":
        return {"query": s(args.get("query"))}
    if tool == "admin_add_source":
        return {"url": s(args.get("url")), "family": s(args.get("family"))}
    if tool == "admin_add_user":
        r = s(args.get("role")).lower()
        return {"email": s(args.get("email")), "role": r if r in ("admin", "dev") else "dev"}
    if tool == "admin_set_model":
        return {"model": s(args.get("model"))}
    # ask
    return {"query": s(args.get("query"))}


def _llm_plan(ctx, goal, page=None, context=None):
    """Ask the BYOK LLM to plan, parse strict JSON, whitelist + coerce. Returns None on
    ANY failure so plan() falls back to the deterministic keyword planner."""
    q = f"GOAL: {goal}"
    if page:
        q += f"\nCURRENT PAGE: {page}"
    # `context` (a short on-screen summary) is untrusted → passed as fenced EVIDENCE.
    evidence = context or ""
    raw = llm.complete(ctx, _PLANNER_SYSTEM, q, evidence, max_tokens=800)
    if not raw:
        return None
    raw = raw.strip()
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z0-9]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
    try:
        obj = json.loads(raw)
    except Exception:
        return None
    steps, summary = _coerce_steps(obj)
    if not steps:
        return None
    return {"summary": summary or "Planned by your assistant.", "mode": "live", "steps": steps}


def plan(ctx, goal, page=None, context=None):
    """Propose an ordered, approve-before-run plan for `goal`.

    ctx = the caller's BYOK LLM context ({"provider","key","model"}) or None. With a key,
    an LLM planner emits strict JSON (mode "live"); with no key we use a deterministic
    keyword planner (mode "mock"). Planning changes NOTHING — every step is a proposal the
    user approves individually via act(). Unknown args are left blank for the UI.
    """
    goal = (goal or "").strip()
    if not goal:
        return {"summary": "No goal provided.", "mode": "mock", "steps": []}
    if llm.available(ctx):
        live = _llm_plan(ctx, goal, page, context)
        if live is not None:
            return live
    return _keyword_plan(goal, page, context)


# ---------------------------------------------------------------------------
# Execution — dispatch ONE approved step to the REAL engines.
# ---------------------------------------------------------------------------
def _resolve_gen(user):
    """Install the caller's BYOK ctx (so gemini/config pick it up) and return
    (ctx, gen) where gen is a grounded generator or None. Mirrors main.py's _user_llm
    for the answer/generate path only. Caller MUST keyctx.clear() in a finally."""
    ctx = apikeys.resolve(user["email"]) if user else None
    keyctx.set_ctx(ctx)
    if not ctx:
        return None, None
    if ctx.get("provider") == "gemini":
        gen = gemini.generate if gemini.available() else None
        return ctx, gen
    gen = lambda query, evidence, history=None: llm.answer(ctx, query, evidence, history)
    return ctx, gen


def _act_ask(con, user, args):
    q = str(args.get("query") or "").strip()
    if not q:
        return False, None, "ask needs a 'query'."
    ctx, gen = _resolve_gen(user)
    try:
        res = assess(con, q, gemini=gen)
    finally:
        keyctx.clear()
    return True, res, None


def _act_compare(con, user, args):
    """Same per-country structured_facts consensus the /api/compare endpoint builds."""
    raw = args.get("countries") or []
    isos = [str(x).strip().upper() for x in raw if str(x).strip()][:4]
    if not isos:
        return False, None, "compare needs at least one country (ISO-2)."
    iso_idx = _iso_index()
    out = []
    for iso in isos:
        c = iso_idx.get(iso)
        if not c:
            out.append({"iso": iso, "found": False})
            continue
        facts = structured_facts(con, c)
        row = {"iso": iso, "country": c["name"], "found": True, "facts": {}}
        for fk, info in facts.items():
            seen, uniq = set(), []
            for v in info["values"]:
                k = (v["family"], v["value"])
                if k in seen:
                    continue
                seen.add(k)
                uniq.append(v)
            if not uniq:
                continue
            fams = sorted({v["family"] for v in uniq if v["family"]})
            consensus = Counter(v["value"] for v in uniq).most_common(1)[0][0]
            row["facts"][fk] = {"label": info["label"], "value": consensus,
                                "families": fams, "verified": len(fams) >= 2}
        out.append(row)
    return True, {"countries": out}, None


def _act_treaty(con, user, args):
    """Treaty corridor: statutory + PRIMARY (IRS Table 1) + grounded assess, exactly like
    the /api/treaty endpoint's core (explicit treaty_pair direction)."""
    iso_idx = _iso_index()
    a = iso_idx.get(str(args.get("src") or "").strip().upper())
    b = iso_idx.get(str(args.get("dst") or "").strip().upper())
    if not a or not b:
        return False, None, "treaty needs valid 'src' and 'dst' ISO-2 codes (e.g. US, IE)."
    t = str(args.get("type") or "dividends").lower()
    if t not in _WHT_FK:
        t = "dividends"
    q = (f"What is the withholding tax rate on {t} paid from {a['name']} to a resident of {b['name']}, "
         f"including any reduced rate under the tax treaty between {a['name']} and {b['name']}?")
    try:
        irs = primary.lookup_treaty(con, a["iso2"], b["iso2"], t)
    except Exception:
        irs = None
    facts = structured_facts(con, a)
    info = facts.get(_WHT_FK[t])
    statutory = info["values"][0]["value"] if info and info["values"] else None
    ctx, gen = _resolve_gen(user)
    try:
        res = assess(con, q, gemini=gen, memo_gen=None, treaty_pair=(a, b))
    finally:
        keyctx.clear()
    res.update({"from": a["name"], "from_iso": a["iso2"], "to": b["name"], "to_iso": b["iso2"],
                "type": t, "statutory_rate": statutory, "primary": irs})
    return True, res, None


def _act_scenario(con, user, args):
    """Multi-hop composition via scenario.compose, plus optional grounded brief polish —
    the same pipeline as the /api/scenario endpoint."""
    raw = args.get("flows") or []
    flows = []
    for f in raw[:scenario.MAX_FLOWS]:
        if not isinstance(f, dict):
            continue
        amt = f.get("amount")
        try:
            amt = float(amt) if amt not in (None, "") else None
        except Exception:
            amt = None
        flows.append({"from_iso": str(f.get("from_iso") or "").upper(),
                      "to_iso": str(f.get("to_iso") or "").upper(),
                      "type": str(f.get("type") or "dividends").lower(), "amount": amt})
    if not flows:
        return False, None, "scenario needs at least one flow {from_iso,to_iso,type,amount?}."
    res = scenario.compose(con, flows)
    ctx, gen = _resolve_gen(user)
    try:
        if gen and not res.get("not_grounded"):
            polished = scenario.polish_brief(res.get("brief"), gen)
            if polished:
                res["brief_ai"] = polished
    finally:
        keyctx.clear()
    return True, res, None


def _act_feed_digest(con, user, args):
    """Ranked news digest. Prefers the §5 digest module (app.digest.digest(ctx, window,
    country, topic)) if present; degrades to the existing feed.digest so it works before/
    without that module. Both are deterministic + mock-safe with no LLM key."""
    ctx = apikeys.resolve(user["email"]) if user else None
    keyctx.set_ctx(ctx)
    try:
        try:
            from . import digest as _digest_mod          # §5 module (may not exist yet)
        except Exception:
            _digest_mod = None
        if _digest_mod is not None and hasattr(_digest_mod, "digest"):
            window = str(args.get("window") or "7d")
            country = args.get("country") or None
            topic = args.get("topic") or None
            res = _digest_mod.digest(ctx, window=window, country=country, topic=topic)
        else:
            res = feed.digest(force=False)               # deterministic fallback digest
    finally:
        keyctx.clear()
    return True, res, None


def _act_memo(con, user, args):
    """Grounded professional-reasoning memo. Uses the native Gemini memo generator when
    the caller's key is Gemini (memo is Gemini-specific), else a grounded assess so the
    result is always deterministic + cited."""
    q = str(args.get("query") or "").strip()
    if not q:
        return False, None, "memo needs a 'query'."
    ctx = apikeys.resolve(user["email"]) if user else None
    keyctx.set_ctx(ctx)
    try:
        memo_gen = gemini.generate_memo if (ctx and ctx.get("provider") == "gemini"
                                            and gemini.available()) else None
        gen = None
        if ctx and ctx.get("provider") == "gemini":
            gen = gemini.generate if gemini.available() else None
        elif ctx:
            gen = lambda query, evidence, history=None: llm.answer(ctx, query, evidence, history)
        res = assess(con, q, gemini=gen, memo_gen=memo_gen)
    finally:
        keyctx.clear()
    return True, res, None


def _act_admin_add_user(con, user, args):
    email = str(args.get("email") or "").strip()
    role = str(args.get("role") or "dev").strip().lower()
    if not email:
        return False, None, "admin_add_user needs an 'email'."
    try:
        r = auth.add_user(email, role, added_by=user["email"])
    except ValueError as e:
        return False, None, str(e)
    auth.audit(user["email"], "admin_add_user", f"{email}:{role} (agent)")
    return True, r, None


def _act_admin_set_model(con, user, args):
    model = str(args.get("model") or "").strip()
    if not re.fullmatch(r"[A-Za-z0-9._-]{3,60}", model):
        return False, None, "Invalid model id."
    rw = connect_rw()
    try:
        rw.execute("INSERT INTO settings(key,value) VALUES('GEMINI_MODEL',?) "
                   "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (model,))
        rw.commit()
    finally:
        rw.close()
    auth.audit(user["email"], "admin_set_model", f"{model} (agent)")
    return True, {"gemini_model": model}, None


def _act_admin_add_source(con, user, args):
    """Source ingestion is CLI-only in this build (no server endpoint exists). Report
    that honestly rather than pretending to write. Still admin-gated by the dispatcher."""
    auth.audit(user["email"], "admin_add_source",
               f"attempt {str(args.get('url') or '')[:120]} (agent)")
    return False, None, "not wired — source ingestion is CLI-only (`taxkb ingest`) in this build."


_ACT_DISPATCH = {
    "ask": _act_ask,
    "compare": _act_compare,
    "treaty": _act_treaty,
    "scenario": _act_scenario,
    "feed_digest": _act_feed_digest,
    "memo": _act_memo,
    "admin_add_user": _act_admin_add_user,
    "admin_set_model": _act_admin_set_model,
    "admin_add_source": _act_admin_add_source,
}


def act(user, tool, args):
    """Execute ONE approved step. Returns {tool, ok, result, error?}.

    Security: admin_* tools require the admin role SERVER-SIDE — a non-admin caller gets a
    403 (fastapi.HTTPException), never a silent pass. Every engine is deterministic and
    grounded, so act() works with no LLM key. Never raises for tool-level failures; those
    come back as ok:false with an error string (only the 403 role gate raises)."""
    tool = str(tool or "").strip()
    args = args if isinstance(args, dict) else {}
    if tool not in _TOOLSET:
        return {"tool": tool, "ok": False, "result": None, "error": f"unknown tool '{tool}'"}
    if tool in _ADMIN_TOOLS and (not user or user.get("role") != "admin"):
        # SERVER-SIDE role enforcement — mirrors require_role("admin") on the admin routes.
        raise HTTPException(403, "Requires role: admin")

    con = connect()
    try:
        fn = _ACT_DISPATCH[tool]
        try:
            ok, result, error = fn(con, user, args)
        except HTTPException:
            raise
        except Exception as e:                 # never leak a stack trace / never crash the route
            return {"tool": tool, "ok": False, "result": None,
                    "error": f"{type(e).__name__}: {str(e)[:160]}"}
    finally:
        con.close()

    out = {"tool": tool, "ok": bool(ok), "result": result}
    if error:
        out["error"] = error
    return out
