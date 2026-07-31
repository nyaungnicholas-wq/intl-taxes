"""Double-check (QC) layer for structured tax facts — the "no flaws" process.

Two tiers:
  • Deterministic checks (live, free): out-of-range values, cross-family
    disagreement, and staleness. Run at answer time and in the audit.
  • LLM source-check (the "second reader", run by scripts/qc_audit.py): re-reads
    the cited evidence and confirms it actually supports the value. Verdicts are
    cached in `fact_qc` and looked up at answer time.

Product decision: facts that fail are NOT hidden — they are surfaced with a
caution flag so the user sees the doubt (see AskPage claim cards).
"""
import re
import json
from datetime import datetime, timezone
from .db import connect, connect_rw

# Plausible bounds per fact key (percent). Absent → no range check (e.g. flags,
# treaty-network counts, threshold amounts).
RANGES = {
    "CIT": (0, 60), "PIT_top": (0, 70), "VAT_GST": (0, 30), "CGT": (0, 60),
    "SSC": (0, 60), "TAX_WEDGE": (0, 70), "GLOBE_MIN_ETR": (0, 30),
    "WHT_dividends": (0, 40), "WHT_interest": (0, 40), "WHT_royalties": (0, 40),
}
# pp spread across families that triggers a 'disagreement' caution.
DISAGREE_TOL = {"WHT_dividends": 5.0, "WHT_interest": 5.0, "WHT_royalties": 5.0}
DEFAULT_TOL = 2.0
STALE_BEFORE = 2024   # facts whose newest source year is older than this are flagged

# Core fact-keys shown in the coverage matrix (rates + specialist tracks).
TRACKED_FACTS = [
    "CIT", "PIT_top", "VAT_GST", "CGT", "SSC",
    "WHT_dividends", "WHT_interest", "WHT_royalties", "TAX_WEDGE",
    "GLOBE_IIR", "GLOBE_QDMTT", "TP_PROFILE", "TREATY_NETWORK",
]


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_schema():
    """Self-healing: the LLM-verdict cache table."""
    con = connect_rw()
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS fact_qc("
            "iso TEXT, fact_key TEXT, family TEXT, value TEXT, "
            "status TEXT, note TEXT, checked_at TEXT, "
            "PRIMARY KEY(iso, fact_key, family))"
        )
        # Covering index for structured-fact lookups (per-country stats scans).
        # Speeds up both the coverage matrix and every live answer's fact retrieval.
        con.execute("CREATE INDEX IF NOT EXISTS idx_stats_lookup ON stats(source_slug, iso, indicator)")
        con.execute("CREATE INDEX IF NOT EXISTS idx_tax_rates_iso ON tax_rates(iso)")
        con.execute("CREATE INDEX IF NOT EXISTS idx_treaties_from ON treaties(from_iso)")
        con.commit()
    finally:
        con.close()


def _rate(v):
    m = re.search(r"\d+(?:\.\d+)?", str(v if v is not None else ""))
    return float(m.group(0)) if m else None


def _year(locator):
    m = re.search(r"(?:19|20)\d{2}", str(locator or ""))
    return int(m.group(0)) if m else None


def deterministic_flags(fact_key, values):
    """`values`: [{family, value, locator}]. Returns a list of flag dicts —
    {code, severity, note} — computed live (no DB, no LLM)."""
    flags = []
    rng = RANGES.get(fact_key)
    rates = [(_rate(v.get("value")), v) for v in values]
    nums = [r for r, _ in rates if r is not None]

    if rng:
        for r, v in rates:
            if r is not None and not (rng[0] <= r <= rng[1]):
                flags.append({"code": "out_of_range", "severity": "error",
                              "note": f"{v.get('family')} value {v.get('value')} outside plausible {rng[0]}–{rng[1]}%"})
    if len(nums) >= 2:
        spread = max(nums) - min(nums)
        if spread > DISAGREE_TOL.get(fact_key, DEFAULT_TOL):
            flags.append({"code": "disagreement", "severity": "warn",
                          "note": f"families differ by {round(spread, 1)}pp ({_fmt(min(nums))}–{_fmt(max(nums))})"})
    years = [y for y in (_year(v.get("locator")) for v in values) if y]
    if years and max(years) < STALE_BEFORE:
        flags.append({"code": "stale", "severity": "warn",
                      "note": f"newest source year {max(years)} (< {STALE_BEFORE})"})
    return flags


def _fmt(n):
    return str(int(n)) if float(n).is_integer() else str(n)


def _stored_flag(con, iso, fact_key):
    """Worst cached LLM verdict for this (iso, fact_key), or None."""
    try:
        row = con.execute(
            "SELECT note FROM fact_qc WHERE iso=? AND fact_key=? AND status='unsupported' LIMIT 1",
            ((iso or "").upper(), fact_key)).fetchone()
    except Exception:
        return None
    if row:
        return {"code": "source_mismatch", "severity": "error",
                "note": row["note"] or "cited source does not support this value"}
    return None


def evaluate(con, iso, fact_key, values):
    """Combine live deterministic flags + cached LLM verdict into a claim qc summary.
    Defensive: never raises (returns ok on any internal error)."""
    try:
        flags = deterministic_flags(fact_key, values)
        sm = _stored_flag(con, iso, fact_key)
        if sm:
            flags.append(sm)
        if not flags:
            return {"status": "ok", "flags": []}
        level = "error" if any(f["severity"] == "error" for f in flags) else "warn"
        return {"status": "caution", "level": level,
                "flags": [f["code"] for f in flags],
                "note": "; ".join(f["note"] for f in flags)}
    except Exception:
        return {"status": "ok", "flags": []}


# ---------------------------------------------------------------------------
# Coverage matrix (country × fact-key)
# ---------------------------------------------------------------------------

def coverage_matrix():
    from .db import country_index
    from .retrieval import structured_facts, FACT_LABELS

    con = connect()
    countries = []
    try:
        for c in country_index():
            facts = structured_facts(con, c)
            cells, present, verified = {}, 0, 0
            for fk in TRACKED_FACTS:
                info = facts.get(fk)
                if not info or not info["values"]:
                    cells[fk] = {"status": "missing", "families": 0, "flagged": False}
                    continue
                fams = sorted({v["family"] for v in info["values"] if v["family"]})
                flagged = bool(deterministic_flags(fk, info["values"]))
                st = "verified" if len(fams) >= 2 else "single"
                cells[fk] = {"status": st, "families": len(fams), "flagged": flagged}
                present += 1
                if st == "verified":
                    verified += 1
            countries.append({"iso": c["iso2"], "country": c["name"],
                              "cells": cells, "present": present, "verified": verified})
    finally:
        con.close()

    countries.sort(key=lambda r: (-r["present"], -r["verified"], r["country"]))
    total = len(countries) * len(TRACKED_FACTS)
    filled = sum(r["present"] for r in countries)
    verified = sum(r["verified"] for r in countries)
    return {
        "fact_keys": TRACKED_FACTS,
        "labels": {fk: FACT_LABELS.get(fk, fk) for fk in TRACKED_FACTS},
        "countries": countries,
        "summary": {"countries": len(countries), "fact_keys": len(TRACKED_FACTS),
                    "cells_total": total, "cells_present": filled, "cells_verified": verified,
                    "cells_missing": total - filled,
                    "pct_present": round(100 * filled / total, 1) if total else 0,
                    "pct_verified": round(100 * verified / total, 1) if total else 0},
    }


# ---------------------------------------------------------------------------
# LLM source-check ("second reader") + audit — used by scripts/qc_audit.py
# ---------------------------------------------------------------------------

_CHECK_SYSTEM = (
    "You are a meticulous tax fact-checker. You are given EVIDENCE (an excerpt from a tax "
    "source) and a CLAIM. Decide ONLY whether the evidence SUPPORTS the claim's value. "
    "Reply with compact JSON and nothing else: "
    '{"supported": "yes" | "no" | "unclear", "why": "<=15 words"}. '
    "Answer 'unclear' if the evidence does not clearly state the figure."
)


def llm_source_check(label, country_name, value, evidence_text):
    """Ask Gemini whether the evidence supports the value. Returns (status, note):
    status in {'ok','unsupported','unclear'}; None if not runnable."""
    from . import gemini
    if not (evidence_text and gemini.available()):
        return None
    ev = str(evidence_text)[:8000]
    q = f"CLAIM: For {country_name}, {label} = {value}."
    out = gemini._run(_CHECK_SYSTEM, q, ev, max_tokens=120)
    if not out:
        return None
    try:
        t = out.strip()
        a, b = t.find("{"), t.rfind("}")
        data = json.loads(t[a:b + 1]) if a != -1 and b != -1 else {}
    except Exception:
        return None
    sup = str(data.get("supported", "")).lower()
    why = str(data.get("why", ""))[:160]
    if sup == "yes":
        return ("ok", why)
    if sup == "no":
        return ("unsupported", why or "cited source does not support this value")
    return ("unclear", why)


def _evidence_for(con, country, fact_key, value):
    """Best available evidence text for an LLM check: the value's own note, plus the
    relevant PwC page section text when we can find it."""
    note = (value.get("note") or "").strip()
    section_like = {
        "CIT": "corporate-income", "VAT_GST": "other-taxes", "PIT_top": "individual-income",
        "WHT_dividends": "withholding", "WHT_interest": "withholding", "WHT_royalties": "withholding",
        "CGT": "income-determination", "SSC": "other-taxes",
    }.get(fact_key)
    page = ""
    if section_like:
        row = con.execute(
            "SELECT markdown FROM pages WHERE country_iso=? AND source_slug='pwc-tax-summaries' "
            "AND section LIKE ? LIMIT 1", (country["iso2"], f"%{section_like}%")).fetchone()
        if row and row["markdown"]:
            page = row["markdown"][:6000]
    body = (note + "\n\n" + page).strip()
    return body if len(body) >= 30 else None


def run_audit(use_llm=True, isos=None, progress=None):
    """Deterministic + (optionally) LLM source-check across covered countries.
    Writes LLM verdicts to fact_qc and returns a report dict."""
    from .db import country_index
    from .retrieval import structured_facts
    from . import gemini

    ensure_schema()
    con = connect()
    rw = connect_rw()
    report = {"countries": 0, "facts": 0, "det_flags": [], "llm_note": None,
              "llm_checked": 0, "llm_unsupported": 0, "llm_unclear": 0, "use_llm": bool(use_llm)}
    llm_on = use_llm and gemini.available()
    if llm_on:
        err = gemini.probe()   # fail loud if the key is unusable (e.g. quota)
        if err:
            report["llm_note"] = f"LLM source-check skipped — {err}"
            report["use_llm"] = False
            llm_on = False
    try:
        for c in country_index():
            if isos and c["iso2"] not in isos:
                continue
            facts = structured_facts(con, c)
            for fk, info in facts.items():
                vals = info.get("values") or []
                if not vals:
                    continue
                report["facts"] += 1
                for f in deterministic_flags(fk, vals):
                    report["det_flags"].append({"iso": c["iso2"], "country": c["name"],
                                                "fact_key": fk, **f})
                if llm_on:
                    for v in vals:
                        ev = _evidence_for(con, c, fk, v)
                        if not ev:
                            continue
                        res = llm_source_check(info["label"], c["name"], v["value"], ev)
                        if not res:
                            continue
                        status, why = res
                        report["llm_checked"] += 1
                        if status == "unsupported":
                            report["llm_unsupported"] += 1
                        elif status == "unclear":
                            report["llm_unclear"] += 1
                        rw.execute(
                            "INSERT OR REPLACE INTO fact_qc(iso,fact_key,family,value,status,note,checked_at) "
                            "VALUES(?,?,?,?,?,?,?)",
                            (c["iso2"], fk, v.get("family"), str(v.get("value")), status, why, _now()))
                    rw.commit()
            report["countries"] += 1
            if progress:
                progress(c["name"])
    finally:
        con.close()
        rw.close()
    return report


def findings(limit=500):
    """Cached LLM findings + run metadata for the Dev QC panel."""
    con = connect()
    try:
        rows = con.execute(
            "SELECT iso, fact_key, family, value, status, note, checked_at FROM fact_qc "
            "WHERE status IN ('unsupported','unclear') ORDER BY status, checked_at DESC LIMIT ?",
            (limit,)).fetchall()
        last = con.execute("SELECT MAX(checked_at) FROM fact_qc").fetchone()[0]
        counts = {r[0]: r[1] for r in con.execute("SELECT status, COUNT(*) FROM fact_qc GROUP BY status")}
        return {"findings": [dict(r) for r in rows], "last_run": last, "counts": counts}
    except Exception:
        return {"findings": [], "last_run": None, "counts": {}}
    finally:
        con.close()
