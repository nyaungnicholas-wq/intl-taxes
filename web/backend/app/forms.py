"""Curated international-tax forms & rules (reference data, stdlib only).

Reads the `tax_forms` table (built by scripts/ingest_tax_forms.py). This is
deliberately SEPARATE from the corroboration model (sources/families): it's
hand-curated reference, not cross-source-verified facts.

Public surface (matches main.py + the FormRule contract in api.ts):
  list_forms(con, iso, category=None, kind=None) -> list[dict]
  contextual(con, iso, fact_keys, query, live)   -> {"items": [...], "note": str|None}
"""
from . import gemini

# FormRule columns in canonical order (mirrors the api.ts shape).
_COLS = ("iso", "jurisdiction", "kind", "code", "name", "category", "purpose",
         "applies_to", "deadline", "thresholds", "authority", "official_url",
         "fact_keys", "notes")


def _safe_url(url):
    """Only http(s) URLs may reach the UI as hrefs (blocks javascript:/data:)."""
    if url and isinstance(url, str) and url.lower().startswith(("http://", "https://")):
        return url
    return None


def _row_to_dict(r):
    """Map a sqlite Row (or any mapping) to the FormRule dict shape.

    - `fact_keys` is stored as a '|'-separated string -> split into a list (drop empties).
    - empty/NULL `iso` -> None (multilateral rows).
    """
    def g(k):
        try:
            return r[k]
        except (KeyError, IndexError, TypeError):
            return None

    raw_fk = g("fact_keys") or ""
    fact_keys = [t.strip() for t in str(raw_fk).split("|") if t and t.strip()]
    iso = g("iso")
    iso = iso.strip().upper() if (iso and str(iso).strip()) else None
    return {
        "iso": iso,
        "jurisdiction": g("jurisdiction"),
        "kind": g("kind"),
        "code": g("code"),
        "name": g("name"),
        "category": g("category"),
        "purpose": g("purpose"),
        "applies_to": g("applies_to"),
        "deadline": g("deadline"),
        "thresholds": g("thresholds"),
        "authority": g("authority"),
        "official_url": _safe_url(g("official_url")),
        "fact_keys": fact_keys,
        "notes": g("notes"),
    }


def list_forms(con, iso, category=None, kind=None):
    """Forms & rules for a jurisdiction PLUS multilateral rows (iso ''/NULL),
    so e.g. OECD Pillar Two surfaces for every country.

    Returns [] gracefully if the table doesn't exist yet (read-only conn can't
    create it — the ingester must be run first)."""
    iso = (iso or "").strip().upper()
    where = ["(iso=? OR iso='' OR iso IS NULL)"]
    params = [iso]
    if category:
        where.append("category=?")
        params.append(category.strip().lower())
    if kind:
        where.append("kind=?")
        params.append(kind.strip().lower())
    sql = ("SELECT iso, jurisdiction, kind, code, name, category, purpose, applies_to, "
           "deadline, thresholds, authority, official_url, fact_keys, notes "
           "FROM tax_forms WHERE " + " AND ".join(where) +
           " ORDER BY kind, category, code")
    try:
        rows = con.execute(sql, params).fetchall()
    except Exception:
        return []
    return [_row_to_dict(r) for r in rows]


# query keyword -> topic tag (matched against a row's category + fact_keys).
_KEYWORD_TAGS = (
    ("withholding", "withholding"),
    ("wht", "withholding"),
    ("treaty", "treaty"),
    ("transfer pricing", "transfer-pricing"),
    ("transfer-pricing", "transfer-pricing"),
    ("controlled foreign", "cfc"),
    ("cfc", "cfc"),
    ("gilti", "gilti"),
    ("pillar two", "pillar-two"),
    ("pillar 2", "pillar-two"),
    ("global minimum", "pillar-two"),
    ("minimum tax", "pillar-two"),
    ("vat", "vat"),
    ("gst", "vat"),
    ("capital gain", "cgt"),
    ("corporate", "corporate"),
    ("cit", "corporate"),
)

# topic tag -> the row category it implies (so a "corporate"/"vat"/"cgt" query
# also matches rows whose category equals the tag, not just fact_keys).
_TAG_CATEGORY = {
    "withholding": "withholding",
    "treaty": "treaty",
    "transfer-pricing": "transfer-pricing",
    "cfc": "anti-avoidance",
    "pillar-two": "pillar-two",
    "vat": "vat",
    "cgt": "cgt",
    "corporate": "corporate",
}


def _query_tags(query):
    q = (query or "").lower()
    tags = set()
    for kw, tag in _KEYWORD_TAGS:
        if kw in q:
            tags.add(tag)
    return tags


def _dedup_by_code(rows, iso):
    """Collapse same-`code` duplicates (e.g. a country's own Pillar Two rule vs.
    the OECD multilateral copy), keeping first position but preferring the
    country-specific row over a multilateral (iso=None) one."""
    iso = (iso or "").strip().upper()
    best, order = {}, []
    for r in rows:
        key = (r.get("code") or "").strip().lower() or id(r)
        if key not in best:
            best[key] = r
            order.append(key)
        elif best[key].get("iso") is None and (r.get("iso") or "").upper() == iso:
            best[key] = r   # swap multilateral → country-specific, keep its slot
    return [best[k] for k in order]


def contextual(con, iso, fact_keys, query, live):
    """Pick the (≤6) most relevant curated forms/rules for a question.

    Scoring: +2 if a row's fact_keys intersect the passed fact_keys; +1 if a
    topic keyword in the query maps to the row's category or fact_keys. Falls
    back to top concept rows + core corporate forms when nothing scores.
    Optionally adds a one-sentence AI `note` (only when `live` and items exist).
    """
    if not iso:
        return {"items": [], "note": None}

    candidates = list_forms(con, iso)
    if not candidates:
        return {"items": [], "note": None}

    fk_set = {str(f).strip() for f in (fact_keys or []) if f and str(f).strip()}
    tags = _query_tags(query)

    scored = []
    for row in candidates:
        score = 0
        row_fks = set(row.get("fact_keys") or [])
        if fk_set and (row_fks & fk_set):
            score += 2
        if tags:
            row_cat = row.get("category")
            for tag in tags:
                if tag in row_fks or _TAG_CATEGORY.get(tag) == row_cat:
                    score += 1
                    break
        if score > 0:
            scored.append((score, row))

    if scored:
        # score desc, then concepts before forms (stable-ish ordering for the UI)
        scored.sort(key=lambda sr: (-sr[0], 0 if sr[1].get("kind") == "concept" else 1))
        items = _dedup_by_code([r for _, r in scored], iso)[:6]
    else:
        # Nothing scored — fall back to a sensible default: a few concept rows
        # plus the core corporate forms for this jurisdiction.
        concepts = [r for r in candidates if r.get("kind") == "concept"][:4]
        corp_forms = [r for r in candidates
                      if r.get("kind") == "form" and r.get("category") == "corporate"][:2]
        items = _dedup_by_code(concepts + corp_forms, iso)[:6]

    note = None
    if live and items:
        try:
            evidence = "\n".join(
                f"[{r.get('authority') or ''}] {r.get('code') or ''} — "
                f"{r.get('name') or ''}: {r.get('purpose') or ''}"
                for r in items
            )
            system = (
                "In ONE sentence (<=40 words, no markdown), tell the user which of "
                "these forms/rules matter for their question and why. Use ONLY the "
                "listed items; do not invent forms."
            )
            out = gemini._run(system, query, evidence, max_tokens=150)
            note = out.strip() if out else None
        except Exception:
            note = None

    return {"items": items, "note": note}
