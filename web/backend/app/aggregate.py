"""Cross-country AGGREGATE query path — "which countries have CIT below 15%?".

The Explore tab could always screen the KB this way; the chat couldn't. This module
detects an aggregate intent and computes the screen DETERMINISTICALLY over the same
data the Explore tab uses (`tax_rates`, latest tax_year per country — the /api/explore
fold), `irs_treaty_wht` (US treaty partners, PRIMARY authority), or the OECD Pillar
Two flags in `stats`. It returns claim dicts in corroborate.assess's shape.

Honesty rules:
  - Coverage is stated inside the claim text ("N of the M countries with a … rate in
    your sources") — the KB does not cover every jurisdiction and never pretends to.
  - A computed screen is not cross-source corroboration: rate screens are
    'single_source' even when rows come from two families. Only the US-treaty-partner
    list (IRS Table 1, a primary authority) earns 'verified'.
  - Values that aren't a clean single number ('0/5/10' brackets, 'NA') are excluded
    from the screen and the exclusion is stated when it exists.
Every figure in the claim text flows into the LLM evidence, so the grounding
backstop (_ungrounded_output) can hold a live answer to it.
"""
import re
from .db import country_index
from .families import family_of

# Claim-text list cap — beyond this the tail is summarized, never silently dropped.
_LIST_CAP = 40

_METRIC_LABEL = {
    "CIT": "corporate income tax (CIT) rate",
    "VAT_GST": "VAT / GST standard rate",
    "PIT_top": "top personal income tax rate",
    "WHT_dividends": "withholding tax on dividends (non-treaty)",
    "WHT_interest": "withholding tax on interest (non-treaty)",
    "WHT_royalties": "withholding tax on royalties (non-treaty)",
}

_COUNTRIES_RE = re.compile(r"\bcountr(?:y|ies)\b", re.I)
_ASK_RE = re.compile(r"\b(which|what|how many|list|name|show|who|where)\b", re.I)
_WHT_RE = re.compile(r"\bwithholding\b|\bwht\b", re.I)
_US_RE = re.compile(r"\b(?:us|u\.s\.|usa|united states|america)\b", re.I)
_TREATY_RE = re.compile(r"\btreat(?:y|ies)\b", re.I)

_BELOW_RE = re.compile(
    r"\b(below|under|less than|lower than|at most|no more than|up to)\s+"
    r"(\d+(?:\.\d+)?)\s*(?:%|percent)?", re.I)
_ABOVE_RE = re.compile(
    r"\b(above|over|more than|greater than|higher than|at least|exceed(?:ing|s)?)\s+"
    r"(\d+(?:\.\d+)?)\s*(?:%|percent)?", re.I)
_ZERO_RE = re.compile(r"\b(?:no|zero|without|0\s*%)\b", re.I)
_TOP_RE = re.compile(r"\b(highest|largest|biggest|top)\b", re.I)
_BOTTOM_RE = re.compile(r"\b(lowest|smallest|cheapest)\b", re.I)


def _metric_of(q):
    if re.search(r"\bdividend", q, re.I) and _WHT_RE.search(q):
        return "WHT_dividends"
    if re.search(r"\binterest\b", q, re.I) and _WHT_RE.search(q):
        return "WHT_interest"
    if re.search(r"\broyalt", q, re.I) and _WHT_RE.search(q):
        return "WHT_royalties"
    if re.search(r"\bcit\b|corporate(?:\s+income)?\s+tax", q, re.I):
        return "CIT"
    if re.search(r"\bvat\b|\bgst\b|consumption tax", q, re.I):
        return "VAT_GST"
    if re.search(r"top personal|personal income tax|\bpit\b", q, re.I):
        return "PIT_top"
    return None


def detect(query):
    """Parse an aggregate intent. Returns a spec dict or None (never raises).

    Kinds: {'kind':'us_treaty'} | {'kind':'globe','indicators':[...]}
         | {'kind':'rates','metric':...,'op':'<'|'<='|'>'|'>='|'==0'|'top'|'bottom','value':float|None}
    """
    q = query or ""
    if not _COUNTRIES_RE.search(q) or not _ASK_RE.search(q):
        return None

    # US treaty partner list — "which countries have a tax treaty with the US?"
    if _TREATY_RE.search(q) and _US_RE.search(q):
        return {"kind": "us_treaty"}

    # Pillar Two membership — "which countries have a qualified QDMTT in force?"
    inds = []
    if re.search(r"\bqdmtt\b|domestic minimum top-?up", q, re.I):
        inds.append("qualified_qdmtt")
    if re.search(r"\biir\b|income inclusion", q, re.I):
        inds.append("qualified_iir")
    if not inds and re.search(r"pillar\s*(?:two|2)|global\s+minimum\s+tax|globe\s+rules?", q, re.I):
        inds = ["qualified_iir", "qualified_qdmtt"]
    if inds:
        return {"kind": "globe", "indicators": inds}

    metric = _metric_of(q)
    if not metric:
        return None
    m = _BELOW_RE.search(q)
    if m:
        op = "<=" if m.group(1).lower() in ("at most", "no more than", "up to") else "<"
        return {"kind": "rates", "metric": metric, "op": op, "value": float(m.group(2))}
    m = _ABOVE_RE.search(q)
    if m:
        op = ">=" if m.group(1).lower() in ("at least",) else ">"
        return {"kind": "rates", "metric": metric, "op": op, "value": float(m.group(2))}
    # Zero only after the threshold forms — "no more than 15%" contains "no".
    if _ZERO_RE.search(q):
        return {"kind": "rates", "metric": metric, "op": "==0", "value": 0.0}
    if _TOP_RE.search(q):
        return {"kind": "rates", "metric": metric, "op": "top", "value": None}
    if _BOTTOM_RE.search(q):
        return {"kind": "rates", "metric": metric, "op": "bottom", "value": None}
    return None


def _rate_num(raw):
    """Single clean numeric rate or None — never coerces brackets like '0/5/10'."""
    s = str(raw or "").strip()
    if not s or s.upper() == "NA":
        return None
    try:
        return float(s)
    except ValueError:
        return None


def _rate_str(v):
    return str(int(v)) if float(v).is_integer() else str(v)


def _fold_latest(con, metric):
    """iso2 -> (rate_text, year, source_slug), keeping the latest tax_year per country
    (the same fold /api/explore uses)."""
    best = {}
    for iso, rate, year, slug in con.execute(
            "SELECT iso, rate_pct, tax_year, source_slug FROM tax_rates WHERE tax_type=?",
            (metric,)):
        y = year or ""
        cur = best.get(iso)
        if cur is None or y > cur[1]:
            best[iso] = (rate, y, slug or "pwc-tax-summaries")
    return best


def _names(cap=None):
    return {c["iso2"]: c["name"] for c in country_index()}, \
           {c["iso3"]: c["name"] for c in country_index()}


def _listing(entries, with_rates=True, cap=None):
    """'Bahamas 0%, Bahrain 0%, … and 3 more' — capped, deterministic order.
    Names-only lists (treaty partners, Pillar Two members) read fine longer than
    rate lists, so they default to a higher cap."""
    if cap is None:
        cap = _LIST_CAP if with_rates else 60
    shown = entries[:cap]
    if with_rates:
        body = ", ".join(f"{n} {_rate_str(r)}%" for n, r in shown)
    else:
        body = ", ".join(n for n, _ in shown)
    extra = len(entries) - len(shown)
    return body + (f", and {extra} more" if extra > 0 else "")


def _claim(text, fact_key, families, primary_backed, citations):
    status = "verified" if primary_backed else ("single_source" if families else "unverified")
    return {
        "text": text,
        "fact_key": fact_key,
        "status": status,
        "source_families": families,
        "families_count": len(families),
        "primary_backed": primary_backed,
        "citations": citations,
    }


_OP_PHRASE = {"<": "below", "<=": "at or below", ">": "above", ">=": "at or above"}


def claims(con, spec):
    """Compute the screen and return claim dicts (possibly one). Never raises."""
    try:
        return _claims(con, spec)
    except Exception:
        return []


def _claims(con, spec):
    by2, by3 = _names()

    if spec["kind"] == "us_treaty":
        rows = con.execute(
            "SELECT DISTINCT partner_iso, official_url FROM irs_treaty_wht").fetchall()
        names = sorted(by2.get(r[0], r[0]) for r in rows)
        url = next((r[1] for r in rows if r[1]), None)
        if not names:
            return []
        text = (f"Countries with US income-tax-treaty withholding rates in IRS Table 1 "
                f"(US as payer): {len(names)} — {_listing([(n, None) for n in names], with_rates=False)}.")
        cites = [{"source": "IRS", "source_slug": "irs-treaty-tables",
                  "locator": "IRS Table 1 — treaty partner list", "url": url,
                  "snippet": f"{len(names)} treaty partner countries with published US-outbound WHT rates.",
                  "value": str(len(names))}]
        return [_claim(text, "AGG_US_TREATY", ["IRS"], True, cites)]

    if spec["kind"] == "globe":
        out = []
        beps = "https://www.oecd.org/tax/beps/"
        for ind in spec["indicators"]:
            rows = con.execute(
                "SELECT iso, MAX(year) FROM stats WHERE source_slug='oecd' AND indicator=? "
                "AND value>=1 GROUP BY iso", (ind,)).fetchall()
            names = sorted(by3.get(r[0], r[0]) for r in rows)
            if not names:
                continue
            label = ("qualified Income Inclusion Rule (IIR)" if ind == "qualified_iir"
                     else "qualified Domestic Minimum Top-up Tax (QDMTT)")
            text = (f"Pillar Two — countries with a {label} in force: {len(names)} — "
                    f"{_listing([(n, None) for n in names], with_rates=False)}.")
            cites = [{"source": "OECD", "source_slug": "oecd",
                      "locator": f"OECD — Pillar Two qualified legislation ({ind})", "url": beps,
                      "snippet": f"{len(names)} jurisdictions with OECD-qualified legislation.",
                      "value": str(len(names))}]
            out.append(_claim(text, f"AGG_{ind.upper()}", ["OECD"], False, cites))
        return out

    # kind == "rates"
    metric, op, value = spec["metric"], spec["op"], spec["value"]
    best = _fold_latest(con, metric)
    if not best:
        return []
    label = _METRIC_LABEL.get(metric, metric)
    entries, families, excluded = [], set(), 0
    for iso, (rate, year, slug) in best.items():
        v = _rate_num(rate)
        if v is None:
            excluded += 1
            continue
        entries.append((by2.get(iso, iso), v, slug))
    entries.sort(key=lambda e: (e[1], e[0]))

    if op in ("<", "<=", ">", ">=", "==0"):
        if op == "<":
            hit = [e for e in entries if e[1] < value]
        elif op == "<=":
            hit = [e for e in entries if e[1] <= value]
        elif op == ">":
            hit = [e for e in entries if e[1] > value]
        elif op == ">=":
            hit = [e for e in entries if e[1] >= value]
        else:
            hit = [e for e in entries if e[1] == 0]
        cond = ("of 0%" if op == "==0"
                else f"{_OP_PHRASE[op]} {_rate_str(value)}%")
        head = f"Countries with a {label} {cond}"
    elif op in ("top", "bottom"):
        hit = (entries[::-1] if op == "top" else entries)[:10]
        head = f"{'Highest' if op == 'top' else 'Lowest'} {label}s among covered countries"
    else:
        return []

    families = sorted({family_of(slug) for _, _, slug in hit if family_of(slug)} or
                      {family_of(slug) for _, _, slug in entries if family_of(slug)})
    coverage = f"{len(hit)} of the {len(entries)} countries with a {label} in your sources"
    tail = (f" ({excluded} more covered countries publish bracketed/multiple rates that "
            f"can't be screened as a single number)") if excluded else ""
    if hit:
        text = f"{head} — {coverage}: {_listing([(n, v) for n, v, _ in hit])}.{tail}"
    else:
        text = (f"{head} — none of the {len(entries)} countries with a {label} in your "
                f"sources matches.{tail}")
    cites = [{"source": fam, "source_slug": None,
              "locator": f"Headline {label}s (latest tax year per country)",
              "url": "https://taxsummaries.pwc.com/" if fam == "PwC" else None,
              "snippet": coverage, "value": None} for fam in families]
    return [_claim(text, f"AGG_{metric}", families, False, cites)]
