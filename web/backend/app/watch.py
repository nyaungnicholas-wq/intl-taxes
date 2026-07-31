"""Live source watch — law-change detection over the KB's own authority pages.

Watches a small per-country set of source URLs (seeded from the `pages` table,
preferring the withholding-tax and corporate-income sections — the two most
change-sensitive rate surfaces), re-fetches them on a schedule with plain
urllib (UA, 15s timeout, size cap), hashes the EXTRACTED TEXT (tags stripped,
whitespace collapsed — so markup churn/ad rotation doesn't false-positive),
and records a `source_updates` row whenever the content hash changes.

All stdlib, no API keys, no LLM. Matching the codebase's self-healing style,
`ensure_schema()` is idempotent and every public function is defensive: a
watch failure must NEVER break the API or a scheduled run — nothing here
raises outward."""
import re
import html
import hashlib
import urllib.request
from datetime import datetime, timezone

from .db import connect, connect_rw

UA = "Mozilla/5.0 (TaxLens; tax-law source-change monitor)"

_MAX_PAGE_BYTES = 3_000_000   # cap the fetched body so a hostile/broken source can't stream unbounded
_PREFERRED_SECTIONS = ("withholding-taxes", "corporate-income")   # most law-change-sensitive
_CHANGE_NOTE = "source content changed — review for law changes"


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# --- schema self-heal ---------------------------------------------------------
def ensure_schema():
    """Idempotently add the watch tables to the KB (created out-of-band by
    scripts/build_db.py, so — as with feed/history/qc — we self-heal here)."""
    try:
        con = connect_rw()
        try:
            con.execute(
                "CREATE TABLE IF NOT EXISTS source_watch("
                "url TEXT PRIMARY KEY, country_iso TEXT, authority TEXT, "
                "last_hash TEXT, last_checked TEXT, last_changed TEXT)")
            con.execute(
                "CREATE TABLE IF NOT EXISTS source_updates("
                "id INTEGER PRIMARY KEY AUTOINCREMENT, url TEXT, country_iso TEXT, "
                "authority TEXT, detected_at TEXT, note TEXT)")
            con.commit()
        finally:
            con.close()
    except Exception:
        pass   # never raises outward — a broken watch must not break startup


# --- seeding ------------------------------------------------------------------
def seed_from_kb(limit_per_country=2):
    """Seed the watchlist from the KB's own `pages` URLs: up to `limit_per_country`
    per jurisdiction, preferring the withholding-tax + CIT sections. Idempotent
    (INSERT OR IGNORE keyed on url) — safe to re-run on every refresh. Returns the
    number of NEW urls added (0 on any failure)."""
    added = 0
    try:
        ensure_schema()
        ro = connect()
        try:
            # Preferred sections first, then anything else — so each country's slots
            # fill with WHT/CIT pages when the KB has them.
            order = " ".join(f"WHEN ? THEN {i}" for i in range(len(_PREFERRED_SECTIONS)))
            rows = ro.execute(
                "SELECT p.url, p.country_iso, p.section, "
                "       COALESCE(s.name, p.source_slug) AS authority "
                "FROM pages p LEFT JOIN sources s ON s.slug = p.source_slug "
                "WHERE p.url LIKE 'http%' AND p.country_iso IS NOT NULL AND p.country_iso != '' "
                f"ORDER BY p.country_iso, CASE p.section {order} ELSE 99 END, p.id",
                _PREFERRED_SECTIONS).fetchall()
        finally:
            ro.close()

        picked, per_country = [], {}
        for r in rows:
            iso = r["country_iso"]
            if per_country.get(iso, 0) >= max(1, int(limit_per_country)):
                continue
            per_country[iso] = per_country.get(iso, 0) + 1
            picked.append((r["url"].strip(), iso, r["authority"] or ""))

        con = connect_rw()
        try:
            for url, iso, authority in picked:
                cur = con.execute(
                    "INSERT OR IGNORE INTO source_watch(url,country_iso,authority) VALUES(?,?,?)",
                    (url, iso, authority[:120]))
                added += cur.rowcount
            con.commit()
        finally:
            con.close()
    except Exception:
        pass
    return added


# --- fetch + text hash --------------------------------------------------------
def _fetch(url, timeout=15):
    # Defense-in-depth against SSRF: only ever fetch plain http(s). Watch URLs come
    # solely from the KB's own page rows today, but this guard keeps the invariant if a
    # future caller ever passes a user-influenced URL (blocks file://, gopher://, etc.).
    from urllib.parse import urlparse
    if urlparse(url).scheme not in ("http", "https"):
        raise ValueError("refusing non-http(s) URL")
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read(_MAX_PAGE_BYTES)


def _extract_text(body):
    """HTML → visible text: drop script/style/head noise, strip tags, unescape
    entities, collapse whitespace. Hashing THIS (not raw bytes) keeps the diff
    signal on content, not on nonces/timestamps/markup churn."""
    try:
        txt = body.decode("utf-8", "replace")
    except Exception:
        txt = str(body)
    txt = re.sub(r"(?is)<(script|style|noscript|head)\b.*?</\1>", " ", txt)
    txt = re.sub(r"(?s)<!--.*?-->", " ", txt)
    txt = re.sub(r"<[^>]+>", " ", txt)
    txt = html.unescape(txt)
    return re.sub(r"\s+", " ", txt).strip()


def _hash(text):
    return hashlib.sha256(text.encode("utf-8", "replace")).hexdigest()


# --- the watch pass -----------------------------------------------------------
def check_all(max_urls=100):
    """One watch pass: fetch up to `max_urls` watched pages — OLDEST-CHECKED FIRST
    (never-checked first of all), so scheduled runs naturally stagger through the
    full list — and compare each page's text hash to the stored one. On change:
    record a source_updates row + roll last_hash/last_changed. First-ever check of
    a url just baselines the hash (no false 'changed' alert). Returns counts; on
    total failure returns zeros — never raises."""
    out = {"checked": 0, "changed": 0, "errors": 0}
    try:
        ensure_schema()
        con = connect_rw()
        try:
            rows = con.execute(
                "SELECT url, country_iso, authority, last_hash FROM source_watch "
                "ORDER BY last_checked IS NOT NULL, last_checked, url LIMIT ?",
                (max(1, int(max_urls)),)).fetchall()
            for r in rows:
                now = _now()
                try:
                    digest = _hash(_extract_text(_fetch(r["url"])))
                except Exception:
                    # Unreachable/blocked page: count it, stamp last_checked so it
                    # rotates to the back of the queue, keep the old hash.
                    out["errors"] += 1
                    con.execute("UPDATE source_watch SET last_checked=? WHERE url=?",
                                (now, r["url"]))
                    con.commit()
                    continue
                out["checked"] += 1
                if r["last_hash"] and digest != r["last_hash"]:
                    out["changed"] += 1
                    con.execute(
                        "INSERT INTO source_updates(url,country_iso,authority,detected_at,note) "
                        "VALUES(?,?,?,?,?)",
                        (r["url"], r["country_iso"], r["authority"], now, _CHANGE_NOTE))
                    con.execute(
                        "UPDATE source_watch SET last_hash=?, last_checked=?, last_changed=? "
                        "WHERE url=?", (digest, now, now, r["url"]))
                else:
                    # First check (baseline) or unchanged — just roll hash + timestamp.
                    con.execute("UPDATE source_watch SET last_hash=?, last_checked=? WHERE url=?",
                                (digest, now, r["url"]))
                con.commit()   # commit per-url: a crash mid-pass loses nothing done so far
        finally:
            con.close()
    except Exception:
        pass
    return out


# --- read side (API) ----------------------------------------------------------
def latest_updates(limit=50):
    """Newest change detections first. Empty list on any failure."""
    try:
        con = connect()
        try:
            return [dict(r) for r in con.execute(
                "SELECT id, url, country_iso, authority, detected_at, note "
                "FROM source_updates ORDER BY id DESC LIMIT ?",
                (min(max(1, int(limit)), 200),))]
        finally:
            con.close()
    except Exception:
        return []


def stats():
    """Watchlist health for the UI: size, coverage, staleness, total detections."""
    try:
        con = connect()
        try:
            w = con.execute(
                "SELECT COUNT(*) AS watched, COUNT(DISTINCT country_iso) AS countries, "
                "COUNT(last_hash) AS baselined, MIN(last_checked) AS oldest_check, "
                "MAX(last_checked) AS newest_check FROM source_watch").fetchone()
            n = con.execute("SELECT COUNT(*) AS n FROM source_updates").fetchone()
            return {**dict(w), "total_updates": n["n"]}
        finally:
            con.close()
    except Exception:
        return {"watched": 0, "countries": 0, "baselined": 0,
                "oldest_check": None, "newest_check": None, "total_updates": 0}
