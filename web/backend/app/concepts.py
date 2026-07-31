"""Conceptual-topic path — grounded answers for country-less concept questions.

"How does Pillar Two work?" used to retrieve nothing structured: no country → no
structured_facts → no claims, so the chat shrugged at passages even though the KB
holds real OECD GloBE facts (minimum ETR, revenue threshold, per-country qualified
IIR/QDMTT flags) and a curated glossary.

This module detects a conceptual query and builds:
  - deterministic CLAIMS from the OECD Pillar Two rows in `stats` (single_source —
    OECD is one family; honesty preserved), and
  - a DEFINITION block from the TaxLens glossary (our curated reference — it is NOT
    a corroborating source family and never counts toward corroboration; it is
    surfaced as labelled reference text only).

Every figure in the claims flows into the LLM evidence, so the grounding backstop
(_ungrounded_output) holds a live answer to it.
"""
import re
from . import glossary

_P2_RE = re.compile(
    r"pillar\s*(?:two|2)\b|global\s+minimum\s+(?:tax|rate|corporate)|\bqdmtt\b|"
    r"income\s+inclusion\s+rule|top-?up\s+tax|globe\s+rules?|\bbeps\s+2", re.I)

# Question-shaped conceptual phrasing — gates the generic glossary concept so a
# stray term mention doesn't hijack a query that means something else.
_CONCEPT_Q_RE = re.compile(
    r"\b(what\s+is|what's|what\s+are|define|definition|explain|how\s+does|how\s+do|"
    r"meaning\s+of|difference\s+between|tell\s+me\s+about)\b", re.I)


def detect(query):
    """Return {'key', 'tokens', 'terms'} for a conceptual query, else None.
    Caller only invokes this when no jurisdiction resolved from the query."""
    q = query or ""
    hits = _glossary_hits(q)
    if _P2_RE.search(q):
        return {"key": "pillar_two",
                "tokens": "Pillar Two GloBE global minimum tax QDMTT IIR",
                "terms": hits}
    if hits and _CONCEPT_Q_RE.search(q):
        return {"key": "glossary",
                "tokens": " ".join(t["term"] for t in hits[:2]),
                "terms": hits}
    return None


def _glossary_hits(q):
    """Glossary terms whose name/alias appears as a whole word in the query,
    longest alias first (max 3)."""
    low = " " + re.sub(r"[^a-z0-9]+", " ", (q or "").lower()) + " "
    out = []
    for t in glossary.terms():
        for a in t["aliases"]:
            al = a.lower()
            if len(al) >= 3 and f" {al} " in low:
                out.append((len(al), t))
                break
    out.sort(key=lambda x: -x[0])
    seen, uniq = set(), []
    for _, t in out:
        if t["term"] in seen:
            continue
        seen.add(t["term"])
        uniq.append(t)
    return uniq[:3]


def build(con, concept):
    """→ {'claims': [...], 'definition': str|None}. Never raises."""
    try:
        claims = _pillar_two_claims(con) if concept["key"] == "pillar_two" else []
    except Exception:
        claims = []
    definition = None
    if concept.get("terms"):
        lines = [f"{t['term']} — {t['definition']}" for t in concept["terms"]]
        definition = ("From the TaxLens glossary (curated reference, not a "
                      "corroborating source):\n" + "\n".join(f"- {ln}" for ln in lines))
    return {"claims": claims, "definition": definition}


_BEPS = "https://www.oecd.org/tax/beps/"


def _cite(locator, snippet, value):
    return [{"source": "OECD", "source_slug": "oecd", "locator": locator,
             "url": _BEPS, "snippet": snippet, "value": value}]


def _claim(text, fact_key, citations):
    # One family (OECD) → honest 'single_source'; never 'verified' without a
    # second family or primary authority (eval invariant).
    return {"text": text, "fact_key": fact_key, "status": "single_source",
            "source_families": ["OECD"], "families_count": 1,
            "primary_backed": False, "citations": citations}


def _pillar_two_claims(con):
    claims = []

    row = con.execute(
        "SELECT value, year FROM stats WHERE source_slug='oecd' AND "
        "indicator='minimum_etr_rate' AND value IS NOT NULL ORDER BY year DESC LIMIT 1"
    ).fetchone()
    if row:
        v = row["value"]
        v = int(v) if float(v).is_integer() else round(v, 2)
        claims.append(_claim(
            f"Pillar Two — global minimum effective tax rate: {v}%",
            "GLOBE_MIN_ETR",
            _cite(f"OECD — GloBE model rules ({row['year']})",
                  "In-scope groups are topped up to the global minimum ETR.", str(v))))

    row = con.execute(
        "SELECT value, year FROM stats WHERE source_slug='oecd' AND "
        "indicator='in_scope_revenue_threshold' AND value IS NOT NULL ORDER BY year DESC LIMIT 1"
    ).fetchone()
    if row:
        v = row["value"]
        v = int(v) if float(v).is_integer() else round(v, 2)
        claims.append(_claim(
            f"Pillar Two — in-scope group revenue threshold: €{v}m annual consolidated revenue",
            "GLOBE_THRESHOLD",
            _cite(f"OECD — GloBE model rules ({row['year']})",
                  "Groups at or above the consolidated-revenue threshold are in scope.", str(v))))

    for ind, label, fk in (
            ("qualified_iir", "qualified Income Inclusion Rule (IIR)", "GLOBE_IIR_COUNT"),
            ("qualified_qdmtt", "qualified Domestic Minimum Top-up Tax (QDMTT)", "GLOBE_QDMTT_COUNT")):
        rows = con.execute(
            "SELECT iso FROM stats WHERE source_slug='oecd' AND indicator=? AND value>=1 "
            "GROUP BY iso", (ind,)).fetchall()
        n = len(rows)
        if not n:
            continue
        sample = _sample_names(con, [r["iso"] for r in rows])
        claims.append(_claim(
            f"Pillar Two — countries with a {label} in force: {n} (e.g. {sample}; ask "
            f"\"which countries have a {('qualified IIR' if ind == 'qualified_iir' else 'qualified QDMTT')}\" for the full list)",
            fk,
            _cite(f"OECD — Pillar Two qualified legislation ({ind})",
                  f"{n} jurisdictions with OECD-qualified legislation in force.", str(n))))
    return claims


def _sample_names(con, iso3s, cap=8):
    from .db import country_index
    by3 = {c["iso3"]: c["name"] for c in country_index()}
    names = sorted(by3.get(i, i) for i in iso3s)
    return ", ".join(names[:cap])
