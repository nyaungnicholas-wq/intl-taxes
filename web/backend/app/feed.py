"""Live international-tax news feed. Pulls from Google News + trusted tax/finance
publishers via RSS (Tax Foundation, Accounting Today, Thomson Reuters, Tax Justice
Network, HMRC) — all free HTTP (no Firecrawl, no API keys). No social/forum sources.
Stored in feed_items, deduped by URL."""
import json
import re
import urllib.parse
import urllib.request
# defusedxml: forbids DTDs / external + internal entity expansion ("billion laughs"),
# so a compromised or MITM'd feed source can't OOM the parser. Drop-in for fromstring().
import defusedxml.ElementTree as ET
from email.utils import parsedate_to_datetime
from datetime import datetime, timezone
from .db import connect, connect_rw, country_index
from .config import get_setting
from . import gemini

UA = "Mozilla/5.0 (TaxLens; international-tax news aggregator)"

# What we track. Google News aggregates the wider web (Yahoo, Reuters, Bloomberg,
# CNBC, the FT, government wires…), so each item keeps its ORIGINAL publisher in
# its `source` label — that's what the credibility rating below grades.
QUERIES = [
    "international tax", "corporate tax reform", "OECD Pillar Two global minimum tax",
    "transfer pricing", "VAT tax change", "tax treaty", "withholding tax",
    "digital services tax", "tax avoidance multinational", "capital gains tax change",
    "IRS guidance", "HMRC tax", "EU tax directive", "tax haven crackdown",
    "global minimum tax implementation", "tariff trade tax",
    "BEPS OECD", "permanent establishment tax", "tax court ruling",
    "European Commission tax", "tax reform legislation", "cross-border taxation",
    "GILTI FDII US international tax", "carbon border adjustment CBAM tax",
]
# Direct RSS feeds from named, trusted publishers (shown verbatim, no Google wrapper).
RSS_FEEDS = [
    ("https://taxfoundation.org/feed/", "Tax Foundation"),
    ("https://www.accountingtoday.com/feed?rss=true", "Accounting Today"),
    ("https://tax.thomsonreuters.com/news/feed/", "Thomson Reuters Tax"),
    ("https://taxjustice.net/feed/", "Tax Justice Network"),
    ("https://itep.org/feed/", "ITEP"),
]
# Atom feeds (parsed separately). GOV.UK exposes department news as clean .atom feeds.
ATOM_FEEDS = [
    ("https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=hm-revenue-customs", "HMRC (GOV.UK)"),
    ("https://www.gov.uk/search/news-and-communications.atom?organisations%5B%5D=hm-treasury", "HM Treasury (GOV.UK)"),
]


_MAX_FEED_BYTES = 5_000_000   # cap the fetched feed body so a hostile source can't stream unbounded


def _get(url, timeout=15):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(_MAX_FEED_BYTES)


def _ts(rfc822):
    try:
        return parsedate_to_datetime(rfc822).timestamp()
    except Exception:
        return 0.0


def _google_news(query):
    url = ("https://news.google.com/rss/search?q=" + urllib.parse.quote(query)
           + "&hl=en-US&gl=US&ceid=US:en")
    out = []
    try:
        root = ET.fromstring(_get(url))
        for it in root.iter("item"):
            srcel = it.find("source")
            src = (srcel.text if srcel is not None else "") or ""
            pub = it.findtext("pubDate") or ""
            out.append({"source": "Google News" + (f" · {src}" if src else ""),
                        "title": it.findtext("title") or "", "url": it.findtext("link") or "",
                        "summary": "", "published": pub, "published_ts": _ts(pub), "topic": query})
    except Exception:
        pass
    return out


_ATOM = "{http://www.w3.org/2005/Atom}"


def _rss(url, source):
    out = []
    try:
        root = ET.fromstring(_get(url))
        for it in root.iter("item"):
            pub = it.findtext("pubDate") or ""
            out.append({"source": source, "title": it.findtext("title") or "",
                        "url": it.findtext("link") or "",
                        "summary": re.sub("<[^>]+>", "", it.findtext("description") or "")[:300],
                        "published": pub, "published_ts": _ts(pub), "topic": source})
    except Exception:
        pass
    return out


def _atom(url, source):
    """Parse a generic Atom feed (e.g. GOV.UK) into feed items."""
    out = []
    try:
        root = ET.fromstring(_get(url))
        for e in root.iter(_ATOM + "entry"):
            linkel = e.find(_ATOM + "link")
            link = linkel.get("href") if linkel is not None else ""
            upd = e.findtext(_ATOM + "updated") or e.findtext(_ATOM + "published") or ""
            ts = 0.0
            try:
                ts = datetime.fromisoformat(upd.replace("Z", "+00:00")).timestamp()
            except Exception:
                pass
            summ = e.findtext(_ATOM + "summary") or e.findtext(_ATOM + "content") or ""
            out.append({"source": source, "title": e.findtext(_ATOM + "title") or "",
                        "url": link, "summary": re.sub("<[^>]+>", "", summ)[:300],
                        "published": upd, "published_ts": ts, "topic": source})
    except Exception:
        pass
    return out


# -----------------------------------------------------------------------------
# INGEST-time tagging — country (ISO) + topic.
#
# Historically the feed guessed an item's country/topic at *request* time by
# substring-matching long country NAMES over 2,000+ items back to 2009 — slow and
# false-positive-prone ("Chad"/"Mali"/"Georgia"/"Turkey" the bird, "China" inside a
# word). We now tag ONCE at ingest into two columns and match by ISO code / alias /
# whole-word name so the match is cheap and precise. Deterministic, no LLM.
# -----------------------------------------------------------------------------

# Generic short country names that are common English words / surnames and cause
# false positives when matched as a bare token. For these we require an ISO code or
# an unambiguous alias, never the bare name. (Kept small + explicit.)
_AMBIGUOUS_NAMES = {"chad", "georgia", "turkey", "jersey", "guinea", "jordan", "mali", "niger"}

# ISO2 codes that are common English words and must NOT be matched as bare tokens
# ("US", "IN", "IT", "IS", "AT", "BE", "SO", "NO", "OR", "AM", "AS", "ME", "HE"…).
# For these we rely on the country NAME / alias instead of the 2-letter code.
_AMBIGUOUS_ISO2 = {"US", "IN", "IT", "IS", "AT", "BE", "SO", "NO", "OR", "AM",
                   "AS", "ME", "HE", "ID", "AL", "LA", "MA", "PA", "TO", "SH"}

# Alias map (lowercase alias -> canonical KB name). Kept in sync in spirit with
# retrieval._COUNTRY_ALIASES; imported lazily to avoid a hard import cycle and to
# stay robust if retrieval is unavailable at some load orders.
def _aliases():
    try:
        from .retrieval import _COUNTRY_ALIASES
        return _COUNTRY_ALIASES
    except Exception:
        return {"uk": "United Kingdom", "usa": "United States", "us": "United States",
                "uae": "United Arab Emirates", "america": "United States"}


_country_matchers_cache = None


def _country_matchers():
    """Build (once) the list of (regex, iso2) matchers used to tag an item's country.
    Sources: KB country_index() names + ISO2 + ISO3, plus retrieval aliases. All
    matched on WHOLE-WORD boundaries (no substring), ambiguous short names/codes
    require the code/alias form. Longest patterns first so specific names win."""
    global _country_matchers_cache
    if _country_matchers_cache is not None:
        return _country_matchers_cache

    name_to_iso2 = {}
    patterns = []  # (text_lower, iso2, is_code)
    for c in country_index():
        iso2 = (c["iso2"] or "").upper()
        iso3 = (c["iso3"] or "").upper()
        name = c["name"] or ""
        if not iso2:
            continue
        name_to_iso2[name.lower()] = iso2
        # Country NAME (whole word), unless it's an ambiguous common word.
        if name.lower() not in _AMBIGUOUS_NAMES:
            patterns.append((name.lower(), iso2, False))
        # ISO3 is safe as an uppercase token (few English-word collisions).
        if iso3:
            patterns.append((iso3, iso2, True))
        # ISO2 only when not an ambiguous common word.
        if iso2 not in _AMBIGUOUS_ISO2:
            patterns.append((iso2, iso2, True))
    # Aliases (uk/usa/uae/…) → canonical name → iso2.
    for alias, canon in _aliases().items():
        iso2 = name_to_iso2.get((canon or "").lower())
        if iso2:
            patterns.append((alias.lower(), iso2, False))

    # Longest first so "united arab emirates" beats "emirates"/"united".
    patterns.sort(key=lambda p: len(p[0]), reverse=True)
    compiled = []
    for text, iso2, is_code in patterns:
        # Codes match case-sensitively as UPPER tokens; names/aliases case-insensitively.
        flags = 0 if is_code else re.IGNORECASE
        pat = re.compile(r"(?<![A-Za-z0-9])" + re.escape(text) + r"(?![A-Za-z0-9])", flags)
        compiled.append((pat, iso2))
    _country_matchers_cache = compiled
    return compiled


def tag_countries(text):
    """ISO2 codes for every KB country named in `text`, de-duped, order-stable.
    Whole-word / ISO-code / alias matching only — NO long-name substring guessing."""
    if not text:
        return []
    out, seen = [], set()
    for pat, iso2 in _country_matchers():
        if iso2 in seen:
            continue
        if pat.search(text):
            seen.add(iso2)
            out.append(iso2)
    return out


# Topic taxonomy (priority-ordered). Mirrors digest.TOPIC_KEYWORDS but kept local so
# feed.py has no import dependency on digest.py (digest imports feed, not vice-versa).
_TOPIC_KEYWORDS = [
    ("pillar-two", ("pillar two", "pillar 2", "global minimum", "globe", "qdmtt", "iir")),
    ("beps", ("beps",)),
    ("treaty", ("treaty", "double taxation")),
    ("withholding", ("withholding", "wht")),
    ("transfer-pricing", ("transfer pricing",)),
    ("digital-services-tax", ("digital services tax", "dst")),
    ("vat-gst", ("vat", "gst", "value added tax", "goods and services tax")),
    ("customs-tariffs", ("tariff", "customs", "duty", "duties", "trade tax")),
    ("court-ruling", ("court", "ruling", "tribunal", "appeal", "verdict", "litigation")),
    ("rate-change", ("rate change", "rate cut", "rate hike", "rate increase", "corporate tax rate")),
    ("guidance", ("guidance", "directive", "regulation", "legislation", "bill", "reform")),
    ("avoidance", ("avoidance", "evasion", "haven", "crackdown")),
]


def tag_topic(text):
    """Single highest-priority topic slug for an item, or 'general'."""
    low = (text or "").lower()
    for slug, kws in _TOPIC_KEYWORDS:
        if any(k in low for k in kws):
            return slug
    return "general"


def _tag_blob(item):
    """Text we tag over: title + summary + topic (the ingest topic label / query)."""
    return " ".join((item.get("title") or "", item.get("summary") or "",
                     item.get("topic") or "")).strip()


# --- schema self-heal + retention -------------------------------------------
def _feed_columns(con):
    return {r[1] for r in con.execute("PRAGMA table_info(feed_items)")}


def _ensure_feed_columns(con):
    """Idempotently add the ingest-tag columns. The feed_items table is created
    out-of-band (scripts/build_db.py), so — matching the codebase's self-healing
    style — we add missing columns here rather than depend on a migration we don't own."""
    cols = _feed_columns(con)
    if "country_iso" not in cols:
        con.execute("ALTER TABLE feed_items ADD COLUMN country_iso TEXT")
    if "item_topic" not in cols:
        con.execute("ALTER TABLE feed_items ADD COLUMN item_topic TEXT")


_DEFAULT_RETENTION_MONTHS = 24   # ignore/prune items older than this (configurable)


def retention_months():
    """How many months of feed history to keep/consider. Configurable via the
    FEED_RETENTION_MONTHS setting (DB settings table or env); 0/blank/invalid →
    default. Values are clamped to a sane 1..600 window."""
    raw = get_setting("FEED_RETENTION_MONTHS", "") or ""
    try:
        n = int(str(raw).strip())
    except Exception:
        return _DEFAULT_RETENTION_MONTHS
    if n <= 0:
        return _DEFAULT_RETENTION_MONTHS
    return min(n, 600)


def retention_cutoff_ts(now_ts=None):
    """Unix ts before which items are considered too old to surface."""
    now = now_ts if now_ts is not None else datetime.now(timezone.utc).timestamp()
    return now - retention_months() * 30 * 86400


def _prune_old(con):
    """Delete items older than the retention window (keeps undated rows, ts<=0)."""
    cutoff = retention_cutoff_ts()
    cur = con.execute("DELETE FROM feed_items WHERE published_ts > 0 AND published_ts < ?", (cutoff,))
    return cur.rowcount


def _backfill_tags(con, batch=2000):
    """One-time (idempotent) tagging of pre-existing rows that have no country_iso /
    item_topic yet. Cheap: runs only over untagged rows, so after the first pass it
    matches nothing. Country stored as a pipe-delimited ISO2 list ('US|GB'); topic as
    a single slug."""
    rows = con.execute(
        "SELECT id,title,summary,topic FROM feed_items "
        "WHERE country_iso IS NULL OR item_topic IS NULL LIMIT ?", (batch,)
    ).fetchall()
    n = 0
    for r in rows:
        item = {"title": r["title"], "summary": r["summary"], "topic": r["topic"]}
        blob = _tag_blob(item)
        iso = "|".join(tag_countries(blob))
        slug = tag_topic(blob)
        con.execute("UPDATE feed_items SET country_iso=?, item_topic=? WHERE id=?",
                    (iso, slug, r["id"]))
        n += 1
    return n


# -----------------------------------------------------------------------------
# Source credibility — a transparent, heuristic rating of each item's PUBLISHER
# (not the individual story). Government/IGO primary sources and major newswires
# rank highest; specialist tax/trade press high; established general media solid;
# aggregators (Yahoo/MSN) re-publish so they sit mid; opinion/contributor lower;
# social/forums lowest (useful signal, but unvetted). It's a triage aid, not an
# endorsement — every card links out so readers can judge for themselves.
# -----------------------------------------------------------------------------

# tier -> (score 0-100, label, one-line rationale)
CRED_TIERS = {
    "official":    (96, "Official",      "Government or IGO primary source"),
    "newswire":    (90, "Newswire",      "Major wire service / financial newsroom"),
    "trade":       (85, "Trade press",   "Specialist tax / professional press"),
    "media":       (76, "Media",         "Established general news outlet"),
    "regional":    (66, "Local media",   "Regional or niche news outlet"),
    "aggregator":  (60, "Aggregator",    "Re-publisher / portal — original source varies"),
    "contributor": (52, "Contributor",   "Opinion, contributor, or blog"),
    "wire":        (42, "Press release", "Automated company / PR wire — not journalism"),
    "social":      (34, "Social",        "Forum / social — unvetted discussion"),
    "unknown":     (50, "Unrated",       "Publisher not recognized"),
}

# (keywords matched against host + publisher name, in order) -> tier. First hit wins.
_TIER_RULES = [
    (["irs.gov", "treasury.gov", "gov.uk", "hmrc", "oecd", "europa.eu", "ec.europa",
      "imf.org", "worldbank", "world bank", "united nations", "ato.gov", "revenue.ie",
      "canada.ca", "bundesfinanz", ".gov", "govt.nz"], "official"),
    (["reuters", "bloomberg", "associated press", "apnews", "financial times", "ft.com",
      "wall street journal", "wsj", "the economist", "economist.com", "dow jones"], "newswire"),
    (["tax foundation", "taxfoundation", "tax notes", "taxnotes", "international tax review",
      "accounting today", "accountingtoday", "law360", "bloomberg tax", "tax justice",
      "taxjustice", "tax policy center", "pwc", "ernst", "kpmg", "deloitte", "step.org",
      "ibfd", "mnetax", "mne tax", "taxscape"], "trade"),
    (["new york times", "nytimes", "washington post", "guardian", "bbc", "cnbc", "cnn",
      "forbes", "fortune", "marketwatch", "business insider", "politico", "axios",
      "the hill", "thehill", "npr", "al jazeera", "aljazeera", "nikkei", "scmp",
      "handelsblatt", "le monde", "time.com", "newsweek", "usa today", "usatoday",
      "abc news", "abc.net.au", "cnbc", "yahoo finance"], "media"),
    (["yahoo", "msn.com", "google news", "flipboard", "smartnews", "apple news"], "aggregator"),
    (["medium.com", "substack", "seeking alpha", "seekingalpha", "wordpress", "blogspot"], "contributor"),
    (["reddit", "twitter", "x.com", "quora", "facebook", "linkedin", "hacker news"], "social"),
]


def _host(url):
    try:
        h = urllib.parse.urlparse(url).hostname or ""
        return h.lower().replace("www.", "")
    except Exception:
        return ""


def _load_json_setting(key, default):
    raw = get_setting(key, "") or ""
    if not raw:
        return default
    try:
        return json.loads(raw)
    except Exception:
        return default


def load_cred_overrides():
    """Admin-tunable rubric: a DB-stored {publisher-keyword(lowercase) -> tier} map
    that takes precedence over the built-in rules. Lets you pin a specific outlet
    (e.g. demote a PR bot, promote a trusted niche source). Invalid tiers ignored."""
    d = _load_json_setting("FEED_CRED_OVERRIDES", {})
    if not isinstance(d, dict):
        return {}
    return {str(k).strip().lower(): str(v) for k, v in d.items()
            if str(k).strip() and str(v) in CRED_TIERS}


def load_tier_scores():
    """Admin score overrides for the tier ladder: {tier_key -> int 0..100}."""
    d = _load_json_setting("FEED_TIER_SCORES", {})
    if not isinstance(d, dict):
        return {}
    out = {}
    for k, v in d.items():
        try:
            if k in CRED_TIERS and 0 <= int(v) <= 100:
                out[k] = int(v)
        except Exception:
            pass
    return out


def effective_tiers():
    """CRED_TIERS with the admin score overrides applied → {tier: (score, label, blurb)}."""
    scores = load_tier_scores()
    return {k: (scores.get(k, v[0]), v[1], v[2]) for k, v in CRED_TIERS.items()}


def load_excluded():
    """Publisher keywords (lowercase) the admin has hidden from the feed entirely."""
    d = _load_json_setting("FEED_EXCLUDED", [])
    if not isinstance(d, list):
        return []
    return [str(x).strip().lower() for x in d if str(x).strip()]


def credibility(source, url, overrides=None, tiers=None):
    """Grade an item's publisher → {tier, score, label, blurb}. Google News links
    are redirect URLs, so we grade the real publisher carried in the source label.
    Admin overrides (load_cred_overrides) win over the built-in rules; tier scores
    come from effective_tiers() so the ladder itself is tunable."""
    if overrides is None:
        overrides = load_cred_overrides()
    if tiers is None:
        tiers = effective_tiers()
    s = (source or "")
    publisher = s.split("·")[-1].strip() if "·" in s else s   # "Google News · Reuters" -> "Reuters"
    host = _host(url)
    if "google" in host:   # redirect host hides the real publisher; use the label
        host = ""
    blob = (host + " " + publisher).lower()

    # 1) Admin overrides take precedence (longest keyword first = most specific).
    for kw in sorted(overrides, key=len, reverse=True):
        if kw and kw in blob:
            score, label, blurb = tiers[overrides[kw]]
            return {"tier": overrides[kw], "score": score, "label": label,
                    "blurb": blurb, "overridden": True}

    # 2) Built-in rules.
    tier = "unknown"
    for kws, t in _TIER_RULES:
        if any(k in blob for k in kws):
            tier = t
            break
    if tier == "unknown":
        # Long-tail heuristics so the bulk of small publishers still get a sensible
        # grade instead of "Unrated".
        if any(k in blob for k in ("globenewswire", "pr newswire", "prnewswire", "business wire",
                                   "businesswire", "accesswire", "stock titan", "stocktitan",
                                   "financialcontent", "newsfile", "einnews", "openpr", "prweb",
                                   "globe newswire", "benzinga", "tipranks", "simply wall", "insider monkey",
                                   "investing.com", "zacks")):
            tier = "wire"
        elif any(k in blob for k in ("news", "times", "post", "herald", "journal", "gazette",
                                     "daily", "tribune", "chronicle", "observer", "review", "radio",
                                     " tv", "press", "report", "bulletin", "telegraph", "express",
                                     "mirror", "standard", "morningstar", "sole 24", "wire", "magazine")):
            tier = "regional"
    score, label, blurb = tiers[tier]
    return {"tier": tier, "score": score, "label": label, "blurb": blurb, "overridden": False}


_TAX_KW = ("tax", " vat", "gst", "withholding", "treaty", "oecd", " irs", "hmrc", "levy", "duty",
           "tariff", "fiscal", "revenue", "pillar two", "transfer pricing", "customs", "excise",
           "income tax", "corporate tax", "deduction", "capital gain", "tax relief")


def _relevant(it):
    # Inherently tax-scoped sources pass through; broad ones (Google News, Accounting
    # Today, r/Accounting, r/personalfinance) are keyword-filtered to stay on-topic.
    src = (it.get("source", "") or "").lower()
    if ("tax foundation" in src or "tax justice" in src or "hmrc" in src
            or src.startswith("reddit · r/tax")):
        return True
    blob = (it.get("title", "") + " " + it.get("topic", "")).lower()
    return any(k in blob for k in _TAX_KW)


def fetch_all():
    items = []
    for q in QUERIES:
        items += _google_news(q)
    for url, src in RSS_FEEDS:
        items += _rss(url, src)
    for url, src in ATOM_FEEDS:
        items += _atom(url, src)
    return [it for it in items if _relevant(it)]


def refresh():
    """Fetch everything and upsert (dedup by URL). Tags country(ISO)+topic AT INGEST.
    Also backfills tags on any legacy rows once and prunes items past the retention
    window. Returns the number of NEW items."""
    now = datetime.now(timezone.utc).isoformat(timespec="seconds")
    cutoff = retention_cutoff_ts()
    con = connect_rw()
    added = 0
    try:
        _ensure_feed_columns(con)
        for it in fetch_all():
            url = (it.get("url") or "").strip()
            if not url.startswith("http") or not it.get("title"):
                continue
            pts = it.get("published_ts") or 0.0
            # Age cutoff: don't ingest items already older than the retention window
            # (undated items, pts<=0, still pass — we can't date them).
            if pts and pts < cutoff:
                continue
            blob = _tag_blob(it)
            iso = "|".join(tag_countries(blob))
            slug = tag_topic(blob)
            cur = con.execute(
                "INSERT OR IGNORE INTO feed_items"
                "(source,title,url,summary,published,published_ts,fetched,topic,country_iso,item_topic) "
                "VALUES(?,?,?,?,?,?,?,?,?,?)",
                (it["source"][:120], it["title"][:300], url, (it.get("summary") or "")[:500],
                 it.get("published", ""), pts, now, it.get("topic", ""), iso, slug))
            added += cur.rowcount
        _backfill_tags(con)      # one-time tag of any legacy/untagged rows
        _prune_old(con)          # retention: drop items past the window
        con.commit()
    finally:
        con.close()
    return added


def latest(limit=60, source=None):
    con = connect()
    try:
        # Load the tunable rubric once for the whole page.
        overrides = load_cred_overrides()
        tiers = effective_tiers()
        excluded = load_excluded()
        # Over-fetch when exclusions are active so the returned count still fills.
        fetch_n = (limit + 300) if excluded else limit

        # Age cutoff: never surface items older than the retention window (undated
        # rows, published_ts<=0, are kept — they can't be aged out).
        cutoff = retention_cutoff_ts()
        sql = ("SELECT source,title,url,summary,published,published_ts,topic,image_url "
               "FROM feed_items WHERE (published_ts <= 0 OR published_ts >= ?)")
        params = [cutoff]
        if source:
            sql += " AND source LIKE ?"
            params.append(f"%{source}%")
        sql += " ORDER BY published_ts DESC, id DESC LIMIT ?"
        params.append(fetch_n)

        out = []
        for r in con.execute(sql, params):
            d = dict(r)
            src_low = (d.get("source", "") or "").lower()
            if excluded and any(ex in src_low for ex in excluded):
                continue  # admin-hidden publisher
            d["image_url"] = d.get("image_url") or None  # keep the key; null when absent
            d["credibility"] = credibility(d.get("source", ""), d.get("url", ""), overrides, tiers)
            out.append(d)
            if len(out) >= limit:
                break
        return out
    finally:
        con.close()


def stats():
    con = connect()
    try:
        n = con.execute("SELECT COUNT(*) FROM feed_items").fetchone()[0]
        newest = con.execute("SELECT MAX(fetched) FROM feed_items").fetchone()[0]
        return {"count": n, "last_refresh": newest}
    finally:
        con.close()


# Window labels → seconds. Anything else falls back to 7d.
_WINDOW_SECONDS = {"7d": 7 * 86400, "30d": 30 * 86400}


def window_seconds(window):
    """Seconds for a digest window label ('7d'/'30d'); defaults to 7d for anything else."""
    return _WINDOW_SECONDS.get((window or "").strip(), _WINDOW_SECONDS["7d"])


def _country_iso_for_filter(country):
    """Map a caller's country filter (name/alias/ISO) to a KB ISO2, or None."""
    if not country:
        return None
    iso = tag_countries(country)
    if iso:
        return iso[0]
    up = country.strip().upper()
    for c in country_index():
        if (c["iso2"] or "").upper() == up or (c["iso3"] or "").upper() == up:
            return (c["iso2"] or "").upper()
    return None


def items_in_window(window="7d", country=None, topic=None, limit=400):
    """Read-helper for the news digest (app/digest.py): feed_items published within
    the window (by published_ts) AND inside the retention window, newest first,
    optionally narrowed by country (matched on the ingest-time country_iso tag, not
    long-name substring) or topic. Excludes admin-hidden publishers. Parametrized SQL
    only. Returns raw item dicts: id,source,title,url,summary,published,published_ts,topic."""
    now_ts = datetime.now(timezone.utc).timestamp()
    # Never look back past retention, even if the window would.
    cutoff = max(now_ts - window_seconds(window), retention_cutoff_ts(now_ts))
    excluded = load_excluded()
    fetch_n = min(int(limit) + 300, 2000) if excluded else min(int(limit), 2000)

    con = connect()
    try:
        have_tags = {"country_iso", "item_topic"} <= _feed_columns(con)
        sql = ("SELECT id,source,title,url,summary,published,published_ts,topic "
               "FROM feed_items WHERE published_ts >= ?")
        params = [cutoff]
        if topic:
            if have_tags:
                # Precise: ingest-time topic slug OR the raw ingest topic label.
                sql += " AND (item_topic = ? OR topic LIKE ?)"
                params += [topic, f"%{topic}%"]
            else:
                sql += " AND topic LIKE ?"
                params.append(f"%{topic}%")
        if country:
            iso = _country_iso_for_filter(country) if have_tags else None
            if iso:
                # Precise: pipe-delimited ISO2 tag ('US|GB') — whole-token match.
                sql += (" AND (country_iso = ? OR country_iso LIKE ? OR "
                        "country_iso LIKE ? OR country_iso LIKE ?)")
                params += [iso, f"{iso}|%", f"%|{iso}", f"%|{iso}|%"]
            else:
                # Fallback (no tags yet / unresolved): coarse name pre-filter.
                like = f"%{country}%"
                sql += " AND (title LIKE ? OR summary LIKE ? OR topic LIKE ?)"
                params += [like, like, like]
        sql += " ORDER BY published_ts DESC, id DESC LIMIT ?"
        params.append(fetch_n)

        out = []
        for r in con.execute(sql, params):
            d = dict(r)
            src_low = (d.get("source", "") or "").lower()
            if excluded and any(ex in src_low for ex in excluded):
                continue  # admin-hidden publisher
            out.append(d)
            if len(out) >= limit:
                break
        return out
    finally:
        con.close()


# -----------------------------------------------------------------------------
# AI "what's happening" digest of the feed.
#
# Cached in a one-row `feed_digest` table. On the GET path we serve the cached
# payload when it exists and isn't very old (>6h forces a regen). We always
# (re)compute `stale` — a soft hint that a regen is *recommended* (cache older
# than ~3h, or new items have arrived since it was built) — even when returning
# the cache. The POST path always regenerates and clears `stale`.
# -----------------------------------------------------------------------------

_DIGEST_REGEN_AFTER = 6 * 3600   # hard: regenerate if older than this on the GET path
_DIGEST_STALE_AFTER = 3 * 3600   # soft: recommend a regen (stale=True) past this age

_DIGEST_SYSTEM = (
    "You are a tax-news editor. Given a list of recent cross-border / international tax HEADLINES "
    "(each line is one headline, prefixed with its source and topic), write a brief situational digest. "
    "First write 2-3 plain-English sentences summarizing what is happening across these headlines right now "
    "(the through-lines and most active themes). Then, on new lines, give 3-5 short takeaway bullets, each on "
    "its own line starting with '- '. Do NOT use markdown bold, headers, or '#'. Do not invent facts, figures, "
    "or stories beyond what the headlines state — if a detail isn't in the headlines, don't claim it. "
    "Keep it tight and concrete."
)


def _ensure_digest_table(con):
    con.execute(
        "CREATE TABLE IF NOT EXISTS feed_digest("
        "id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT, generated_at TEXT, "
        "item_count INTEGER, max_ts REAL)"
    )


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _max_ts(items):
    return max((it.get("published_ts") or 0.0) for it in items) if items else 0.0


def _parse_live(text, items):
    """Split a model reply into a lead paragraph (summary) + '- '/'•' bullet highlights."""
    summary_lines, highlights = [], []
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            # A blank line after we've started collecting bullets ends the block;
            # before bullets it just separates paragraphs.
            continue
        if line.startswith("- ") or line.startswith("• ") or line.startswith("* "):
            highlights.append(line[2:].strip())
        elif line.startswith("-") and len(line) > 1 and not line[1].isdigit():
            highlights.append(line[1:].strip())
        elif not highlights:
            summary_lines.append(line)
        else:
            # Continuation of the last bullet (wrapped line).
            if highlights:
                highlights[-1] = (highlights[-1] + " " + line).strip()
    summary = " ".join(summary_lines).strip()
    highlights = [h for h in highlights if h][:5]
    if not summary:
        # No clear lead paragraph parsed — fall back to a deterministic one.
        summary = _mock_summary(items)
    return summary, highlights


def _topic_counts(items):
    counts = {}
    for it in items:
        t = (it.get("topic") or "").strip() or "general"
        counts[t] = counts.get(t, 0) + 1
    return counts


def _mock_summary(items):
    counts = _topic_counts(items)
    top = sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[:3]
    most = ", ".join(f"{t} ({n})" for t, n in top) if top else "—"
    n = len(items)
    k = len(counts)
    return (f"{n} {'story' if n == 1 else 'stories'} across {k} "
            f"{'theme' if k == 1 else 'themes'} over the last few days — most active: {most}.")


def _mock_highlights(items):
    out = []
    for it in items[:5]:
        src = (it.get("source") or "").strip() or "Feed"
        title = (it.get("title") or "").strip()
        if title:
            out.append(f"{src}: {title}")
    return out


def _generate(items):
    """Build a fresh digest payload (without cache/stale bookkeeping)."""
    if not items:
        return {
            "summary": "The feed is empty right now — refresh to pull the latest cross-border tax headlines.",
            "highlights": [],
            "generated_at": _now_iso(),
            "model": None,
            "mode": "mock",
            "item_count": 0,
        }

    if gemini.available():
        evidence = "\n".join(
            f"[{(it.get('source') or '').strip()} · {(it.get('topic') or '').strip()}] {(it.get('title') or '').strip()}"
            for it in items if (it.get("title") or "").strip()
        )
        query = "Summarize the most important cross-border tax developments in this feed right now."
        text = gemini._run(_DIGEST_SYSTEM, query, evidence, max_tokens=700)
        if text:
            summary, highlights = _parse_live(text, items)
            if not highlights:
                highlights = _mock_highlights(items)  # model gave prose only — still show items
            return {
                "summary": summary,
                "highlights": highlights,
                "generated_at": _now_iso(),
                "model": get_setting("GEMINI_MODEL", "gemini-2.5-flash"),
                "mode": "live",
                "item_count": len(items),
            }
        # _run returned None -> fall through to mock.

    return {
        "summary": _mock_summary(items),
        "highlights": _mock_highlights(items),
        "generated_at": _now_iso(),
        "model": None,
        "mode": "mock",
        "item_count": len(items),
    }


def _age_seconds(generated_at):
    try:
        gen = datetime.fromisoformat(generated_at)
        if gen.tzinfo is None:
            gen = gen.replace(tzinfo=timezone.utc)
        return max(0.0, (datetime.now(timezone.utc) - gen).total_seconds())
    except Exception:
        return float("inf")


def digest(force=False):
    """Return the feed digest (FeedDigest shape). GET path serves a fresh cache;
    POST path (force=True) always regenerates. `stale` flags when a regen is due."""
    items = latest(30)
    cur_max_ts = _max_ts(items)

    con = connect_rw()
    try:
        _ensure_digest_table(con)
        row = con.execute(
            "SELECT payload, generated_at, item_count, max_ts FROM feed_digest WHERE id=1"
        ).fetchone()

        cached = None
        if row and row["payload"]:
            try:
                cached = json.loads(row["payload"])
            except Exception:
                cached = None

        # Decide whether to (re)generate.
        if force or cached is None:
            regen = True
        else:
            regen = _age_seconds(cached.get("generated_at", "")) > _DIGEST_REGEN_AFTER

        if regen:
            payload = _generate(items)
            payload["stale"] = False  # freshly built
            con.execute(
                "INSERT INTO feed_digest(id,payload,generated_at,item_count,max_ts) VALUES(1,?,?,?,?) "
                "ON CONFLICT(id) DO UPDATE SET payload=excluded.payload, generated_at=excluded.generated_at, "
                "item_count=excluded.item_count, max_ts=excluded.max_ts",
                (json.dumps(payload), payload["generated_at"], payload.get("item_count", 0), cur_max_ts),
            )
            con.commit()
            return payload

        # Serve the cache, but recompute the soft `stale` hint each time.
        old = _age_seconds(cached.get("generated_at", "")) > _DIGEST_STALE_AFTER
        new_items = cur_max_ts > (row["max_ts"] or 0.0)
        cached["stale"] = bool(old or new_items)
        # Self-heal any missing/legacy keys so the returned shape is always complete.
        cached.setdefault("highlights", [])
        cached.setdefault("model", None)
        cached.setdefault("mode", "mock")
        cached.setdefault("item_count", len(items))
        cached.setdefault("summary", "")
        return cached
    finally:
        con.close()
