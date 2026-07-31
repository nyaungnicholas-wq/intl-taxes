"""Retrieve evidence from the KB: structured rate facts (cross-source) + FTS passages."""
import re
from collections import Counter
from .families import family_of, DERIVED, EXCLUDED

def safe_url(url):
    """Only http(s) URLs may reach the UI as hrefs — blocks javascript:/data: from scraped data."""
    if url and isinstance(url, str) and url.lower().startswith(("http://", "https://")):
        return url
    return None


FACT_LABELS = {
    "CIT": "Corporate income tax (CIT) rate",
    "PIT_top": "Top personal income tax rate",
    "VAT_GST": "VAT / GST standard rate",
    "CGT": "Capital gains tax rate",
    "TAX_WEDGE": "Tax wedge (income tax + social security, % of labour cost)",
    "SSC": "Social security contributions (employer + employee)",
    "WHT_dividends": "Withholding tax on dividends (non-treaty)",
    "WHT_interest": "Withholding tax on interest (non-treaty)",
    "WHT_royalties": "Withholding tax on royalties (non-treaty)",
    # Specialist cross-border tracks (OECD-sourced).
    "GLOBE_IIR": "Pillar Two — Income Inclusion Rule (IIR) in force",
    "GLOBE_QDMTT": "Pillar Two — Domestic Minimum Top-up Tax (QDMTT) in force",
    "GLOBE_MIN_ETR": "Global minimum effective tax rate (Pillar Two)",
    "GLOBE_THRESHOLD": "Pillar Two in-scope group revenue threshold (€m)",
    "TP_PROFILE": "Transfer pricing — OECD country profile",
    "TREATY_NETWORK": "Tax treaty network",
}

def norm_factkey(text):
    t = (text or "").lower()
    if "statutory" in t and ("corporate" in t or "cit" in t): return "CIT"
    if t.strip() == "cit" or "corporate income tax" in t: return "CIT"
    if "vat" in t or "gst" in t or "consumption tax" in t or "goods & services" in t or "goods and services" in t: return "VAT_GST"
    if "pit_top" in t or "top personal" in t or ("personal income" in t and "top" in t): return "PIT_top"
    # CGT must be checked before the WHT rules ("capital gains" never contains
    # dividend/interest/royalty, so order vs. CIT is what matters: keep it after CIT).
    if t.strip() == "cgt" or "capital gain" in t: return "CGT"
    if t.strip() == "ssc" or "social security" in t or "social insurance" in t or "payroll tax" in t: return "SSC"
    if "wht_div" in t or "dividend" in t: return "WHT_dividends"
    if "wht_int" in t or "interest" in t: return "WHT_interest"
    if "wht_roy" in t or "royalt" in t: return "WHT_royalties"
    return None

# Common short-forms / aliases → the canonical KB country name. Used only as a
# fallback when no full name or ISO code matched, so it can't override a real name.
# (Surfaced by the eval harness: "the UK", "UAE", "Holland", "Czech Republic" etc.
# were silently undetected.)
_COUNTRY_ALIASES = {
    "uk": "United Kingdom", "u k": "United Kingdom", "britain": "United Kingdom",
    "great britain": "United Kingdom", "england": "United Kingdom",
    "usa": "United States", "u s a": "United States", "u s": "United States",
    "us": "United States", "america": "United States",
    "uae": "United Arab Emirates", "u a e": "United Arab Emirates",
    "emirates": "United Arab Emirates", "dubai": "United Arab Emirates", "abu dhabi": "United Arab Emirates",
    "holland": "Netherlands",
    "czech republic": "Czechia", "czech": "Czechia",
    "korea": "South Korea",
    "swiss": "Switzerland",
}


def detect_country(con, query):
    from .db import country_index
    idx = country_index()
    # Normalize punctuation to spaces so "Ireland?" / "Ireland," still match " ireland ".
    q = " " + re.sub(r"[^a-z0-9]+", " ", query.lower()) + " "
    # ISO codes only match as UPPERCASE tokens in the original query, so the word
    # "in" doesn't match India (IN), "is" doesn't match Iceland (IS), etc.
    upper = set(re.findall(r"\b[A-Z]{2,3}\b", query))
    best = None
    for c in idx:
        if (" " + c["name"].lower() + " ") in q or c["iso2"] in upper or c["iso3"] in upper:
            if best is None or len(c["name"]) > len(best["name"]):
                best = c
    if best:
        return best
    # Alias fallback — longest alias first so "united arab emirates" beats "emirates".
    by_name = {c["name"].lower(): c for c in idx}
    for alias in sorted(_COUNTRY_ALIASES, key=len, reverse=True):
        if (" " + alias + " ") in q:
            c = by_name.get(_COUNTRY_ALIASES[alias].lower())
            if c:
                return c
    return None


def countries_in_text_order(con, query):
    """All KB jurisdictions named in the query, ORDERED BY WHERE THEY APPEAR IN THE
    TEXT (earliest first), de-duped by iso2. This is the shared corridor/direction
    helper: for a treaty/scenario/compare corridor the FIRST country in the user's
    text is the payer and the SECOND is the partner. Ordering by text position (not
    by internal country_index / DB order) is what stops "from Ireland to the US" from
    silently inverting to US->Ireland (WHT rates differ by direction).

    Detection mirrors detect_country (full name, UPPERCASE ISO-2/3 tokens, and the
    short-form alias fallback) so the same jurisdictions resolve; only the ORDER of
    the returned list is defined by text position. Single-country detection is
    unaffected — callers that want one country still use detect_country."""
    from .db import country_index
    idx = country_index()
    low = query.lower()
    # Punctuation-normalized, space-PADDED copy so a name at the very start/end of the
    # query ("...united states") still matches " united states " and positions line up.
    padded = " " + re.sub(r"[^a-z0-9]", " ", low) + " "
    # UPPERCASE ISO tokens with their positions, so "IE"/"IRL" contribute a position.
    upper_pos = {}
    for m in re.finditer(r"\b[A-Z]{2,3}\b", query):
        upper_pos.setdefault(m.group(0), m.start())
    by_name = {c["name"].lower(): c for c in idx}

    def _pos(c):
        """Earliest character index at which country `c` is referenced, or None.
        Name/alias positions are taken against `padded` and ISO positions against the
        raw query; both live in a shared, monotonic index space (the leading pad is a
        constant +1 offset), so relative ordering across the mix is correct."""
        cands = []
        name_pos = padded.find(" " + c["name"].lower() + " ")
        if name_pos != -1:
            cands.append(name_pos)
        for iso in (c["iso2"], c["iso3"]):
            if iso in upper_pos:
                cands.append(upper_pos[iso] + 1)           # +1 to share the padded offset
        return min(cands) if cands else None

    found = []
    seen = set()
    for c in idx:
        if c["iso2"] in seen:
            continue
        p = _pos(c)
        if p is not None:
            found.append((p, c))
            seen.add(c["iso2"])

    # Alias fallback (e.g. "the UK", "USA", "Holland") — only add a jurisdiction that
    # wasn't already matched by full name / ISO code, positioned at the alias's spot in
    # the SAME `padded` index space so its order relative to the others is correct.
    for alias in sorted(_COUNTRY_ALIASES, key=len, reverse=True):
        target = by_name.get(_COUNTRY_ALIASES[alias].lower())
        if not target or target["iso2"] in seen:
            continue
        ap = padded.find(" " + alias + " ")
        if ap != -1:
            found.append((ap, target))
            seen.add(target["iso2"])

    found.sort(key=lambda pc: pc[0])
    return [c for _, c in found]


def _tokens(query):
    return [t for t in re.findall(r"[A-Za-z0-9]+", query) if len(t) > 2][:8]

def _clean_window(text):
    """Strip scraped-markdown noise (HTML comments, table pipes, heading marks) for display."""
    text = re.sub(r"<!--.*?-->", " ", text, flags=re.S)
    text = text.replace("|", " ")
    text = re.sub(r"[#>`*_]{1,}", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip()

def _snippet(md, tokens, width=260):
    """Build a clean snippet in Python (SQLite snippet() is slow over multi-MB docs)."""
    if not md:
        return ""
    low = md.lower()
    pos = -1
    for t in tokens:
        p = low.find(t.lower())
        if p != -1:
            pos = p
            break
    if pos < 0:
        pos = 0
    start, end = max(0, pos - 70), min(len(md), pos + width)
    s = _clean_window(md[start:end])
    return ("…" if start > 0 else "") + s + ("…" if end < len(md) else "")

def fts_search(con, query, limit=12):
    toks = _tokens(query)
    if not toks:
        return []
    m = " OR ".join(f'"{t}"' for t in toks)
    try:
        rows = con.execute(
            "SELECT page_id, source_slug, country, section, bm25(pages_fts) AS rank FROM pages_fts "
            "WHERE pages_fts MATCH ? ORDER BY bm25(pages_fts) LIMIT ?", (m, limit)).fetchall()
    except Exception:
        return []
    out = []
    for r in rows:
        p = con.execute("SELECT url, title, markdown FROM pages WHERE id=?", (r["page_id"],)).fetchone()
        out.append({
            "kind": "text", "page_id": r["page_id"], "source_slug": r["source_slug"],
            "family": family_of(r["source_slug"]),
            "derived": r["source_slug"] in DERIVED,
            "country": r["country"], "section": r["section"], "rank": r["rank"],
            "title": p["title"] if p else None,
            "url": safe_url(p["url"] if p else None),
            "snippet": _snippet(p["markdown"] if p else "", toks),
        })
    return out

PWC_BASE = "https://taxsummaries.pwc.com/"

def structured_facts(con, country):
    """factkey -> {label, values:[{family, source_slug, value, note, locator, url}]}"""
    if not country:
        return {}
    facts = {}

    def add(fk, family, slug, value, note, locator, url):
        if fk not in facts:
            facts[fk] = {"label": FACT_LABELS.get(fk, fk), "values": []}
        facts[fk]["values"].append({"family": family, "source_slug": slug,
                                     "value": str(value), "note": note, "locator": locator, "url": safe_url(url)})

    # Headline rates from tax_rates. Most rows are PwC-published; some (e.g. the
    # Trading Economics social-security backfill) carry their own source_slug, so
    # attribute the family per-row instead of assuming PwC.
    for r in con.execute("SELECT tax_type, rate_pct, note, tax_year, source_slug FROM tax_rates WHERE iso=?", (country["iso2"],)):
        fk = norm_factkey(r["tax_type"]) or r["tax_type"]
        slug = r["source_slug"] or "pwc-tax-summaries"
        fam = family_of(slug) or "PwC"
        if slug == "trading-economics":
            locator = f"Trading Economics — Social Security Rate ({r['tax_year']})"
            url = "https://tradingeconomics.com/" + country["name"].lower().replace(" ", "-") + "/social-security-rate"
        else:
            locator = f"PwC Worldwide Tax Summaries — {country['name']} ({r['tax_year']})"
            url = PWC_BASE + country["name"].lower().replace(" ", "-")
        add(fk, fam, slug, r["rate_pct"], r["note"], locator, url)

    # OECD statutory CIT + VAT standard (stats, latest year, ISO3)
    for like, fk in [("%Statutory%", "CIT"), ("%VAT%", "VAT_GST"), ("%standard rate%", "VAT_GST")]:
        row = con.execute(
            "SELECT indicator, value, year FROM stats WHERE source_slug='oecd' AND iso=? "
            "AND indicator LIKE ? AND value IS NOT NULL ORDER BY year DESC LIMIT 1",
            (country["iso3"], like)).fetchone()
        if row:
            add(fk, "OECD", "oecd", round(row["value"], 2), row["indicator"],
                f"OECD — {row['indicator'][:60]} ({row['year']})", None)

    # OECD tax wedge — income tax + employee & employer social-security
    # contributions as % of labour cost (the best-covered social-security burden
    # measure; single, no children, average wage). Latest year, ISO3.
    tw = con.execute(
        "SELECT indicator, value, year FROM stats WHERE source_slug='oecd' AND iso=? "
        "AND indicator LIKE 'Average tax wedge%' AND value IS NOT NULL ORDER BY year DESC LIMIT 1",
        (country["iso3"],)).fetchone()
    if tw:
        add("TAX_WEDGE", "OECD", "oecd", round(tw["value"], 1), tw["indicator"],
            f"OECD — {tw['indicator'][:60]} ({tw['year']})", None)

    # EY extracted rates (stats, match by ISO or name)
    for row in con.execute(
        "SELECT indicator, value FROM stats WHERE source_slug='ey-tax-guides' "
        "AND (iso=? OR iso=? OR country=?) AND value IS NOT NULL",
        (country["iso2"], country["iso3"], country["name"])):
        fk = norm_factkey(row["indicator"])
        if fk:
            add(fk, "EY", "ey-tax-guides", row["value"], row["indicator"],
                f"EY Worldwide Tax Guide — {country['name']}",
                "https://www.ey.com/en_gl/technical/tax-guides")

    # Tax Foundation & Eurostat headline rates (free, independent families).
    # CIT / VAT_GST / top PIT, latest year. Match ISO-3 first, then ISO-2 / name
    # as a fallback (mirrors the EY block). Each becomes another corroborating family.
    for slug, fam, url in (
        ("tax-foundation", "Tax Foundation", "https://taxfoundation.org/"),
        ("eurostat", "Eurostat", "https://ec.europa.eu/eurostat"),
    ):
        for like, fk in (("%Statutory%Corporate%", "CIT"),
                         ("%VAT%", "VAT_GST"),
                         ("%standard rate%", "VAT_GST"),
                         ("%top personal%", "PIT_top")):
            row = con.execute(
                "SELECT indicator, value, year FROM stats WHERE source_slug=? "
                "AND (iso=? OR iso=? OR country=?) AND indicator LIKE ? "
                "AND value IS NOT NULL ORDER BY year DESC LIMIT 1",
                (slug, country["iso3"], country["iso2"], country["name"], like)).fetchone()
            if row:
                add(fk, fam, slug, round(row["value"], 2), row["indicator"],
                    f"{fam} — {row['indicator']} ({row['year']})", url)

    # --- Pillar Two / global minimum tax (OECD, per country; ISO-3 keyed) ---
    _BEPS = "https://www.oecd.org/tax/beps/"
    p2_in_force = False
    for ind, fk in (("qualified_iir", "GLOBE_IIR"), ("qualified_qdmtt", "GLOBE_QDMTT")):
        row = con.execute(
            "SELECT value, year FROM stats WHERE source_slug='oecd' AND iso=? AND indicator=? "
            "AND value IS NOT NULL ORDER BY year DESC LIMIT 1", (country["iso3"], ind)).fetchone()
        if row and float(row["value"]) >= 1:
            p2_in_force = True
            add(fk, "OECD", "oecd", f"In force (since {row['year']})", "OECD qualified legislation",
                f"OECD — Pillar Two qualified legislation ({row['year']})", _BEPS)
    # Global Pillar Two constants — only attach where Pillar Two is actually in force.
    if p2_in_force:
        for ind, fk, suffix in (("minimum_etr_rate", "GLOBE_MIN_ETR", "%"),
                                ("in_scope_revenue_threshold", "GLOBE_THRESHOLD", "")):
            row = con.execute(
                "SELECT value, year FROM stats WHERE source_slug='oecd' AND indicator=? "
                "AND value IS NOT NULL ORDER BY year DESC LIMIT 1", (ind,)).fetchone()
            if row:
                val = round(row["value"], 2)
                val = int(val) if float(val).is_integer() else val
                add(fk, "OECD", "oecd", f"{val}{suffix}", "OECD GloBE rules",
                    f"OECD — GloBE model rules ({row['year']})", _BEPS)

    # --- Transfer pricing (OECD country profile flag, per country) ---
    tp = con.execute(
        "SELECT value, year FROM stats WHERE source_slug='oecd' AND iso=? "
        "AND indicator='has_tp_country_profile' AND value IS NOT NULL ORDER BY year DESC LIMIT 1",
        (country["iso3"],)).fetchone()
    if tp and float(tp["value"]) >= 1:
        add("TP_PROFILE", "OECD", "oecd", "Published", "OECD TP country profile",
            f"OECD — Transfer Pricing Country Profile ({tp['year']})",
            "https://www.oecd.org/tax/transfer-pricing/transfer-pricing-country-profiles.htm")

    # --- Tax-treaty network size (from the parsed PwC treaty table) ---
    try:
        n = con.execute("SELECT COUNT(*) FROM treaties WHERE from_iso=?", (country["iso2"],)).fetchone()[0]
    except Exception:
        n = 0
    if n:
        add("TREATY_NETWORK", "PwC", "pwc-tax-summaries",
            f"{n} treaty partners with reduced WHT", "treaty withholding table",
            f"PwC Worldwide Tax Summaries — {country['name']} treaty WHT table",
            PWC_BASE + country["name"].lower().replace(" ", "-"))

    return facts

def full_pages_text(con, query, country, max_total=26000, per_page=7000):
    """Assemble FULL source-page text (not snippets) for a detailed explanation —
    top FTS matches + all of the country's PwC section pages. Excludes removed sources."""
    parts, total, seen = [], 0, set()
    ids = []
    toks = _tokens(query)
    if toks:
        m = " OR ".join(f'"{t}"' for t in toks)
        try:
            for r in con.execute("SELECT page_id, source_slug FROM pages_fts WHERE pages_fts MATCH ? "
                                 "ORDER BY bm25(pages_fts) LIMIT 25", (m,)):
                if r["source_slug"] not in EXCLUDED:
                    ids.append(r["page_id"])
        except Exception:
            pass
    if country:
        for r in con.execute("SELECT id FROM pages WHERE country_iso=? AND source_slug='pwc-tax-summaries'",
                             (country["iso2"],)):
            ids.append(r["id"])
    for pid in ids:
        if pid in seen:
            continue
        seen.add(pid)
        row = con.execute("SELECT source_slug, country, section, markdown FROM pages WHERE id=?", (pid,)).fetchone()
        if not row or row["source_slug"] in EXCLUDED or not row["markdown"]:
            continue
        body = _clean_window(row["markdown"][:per_page])
        if len(body) < 40:
            continue
        label = f"[{family_of(row['source_slug']) or row['source_slug']}] {row['country'] or ''} {row['section'] or ''}".strip()
        chunk = f"--- {label} ---\n{body}\n"
        if total + len(chunk) > max_total:
            break
        parts.append(chunk)
        total += len(chunk)
    return "\n".join(parts)


def macro_stats(con, country, limit=6):
    """A few latest macro tax-revenue figures (World Bank / IMF / ICTD / Eurostat) for context."""
    if not country:
        return []
    out = []
    # ICTD and Eurostat revenue rows carry "% of GDP" — scope those families to the
    # revenue indicator so we don't pull Eurostat's VAT-rate rows in as macro context.
    macro_sources = (
        ("worldbank", None),
        ("imf", None),
        ("ictd", "%GDP%"),
        ("eurostat", "%GDP%"),
    )
    for slug, like in macro_sources:
        if like:
            row = con.execute(
                "SELECT indicator, value, year FROM stats WHERE source_slug=? AND iso=? "
                "AND value IS NOT NULL AND (indicator LIKE ? OR unit LIKE ?) "
                "ORDER BY year DESC LIMIT 1", (slug, country["iso3"], like, like)).fetchone()
        else:
            row = con.execute(
                "SELECT indicator, value, year FROM stats WHERE source_slug=? AND iso=? "
                "AND value IS NOT NULL ORDER BY year DESC LIMIT 1", (slug, country["iso3"])).fetchone()
        if row:
            out.append({"family": family_of(slug), "source_slug": slug, "indicator": row["indicator"],
                        "value": round(row["value"], 2), "year": row["year"], "country": country["name"]})
    return out
