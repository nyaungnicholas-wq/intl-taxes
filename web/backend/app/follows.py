"""Follow & Alert — per-user country follows over the KB's own signals.

A user follows countries (stored as ISO2); alerts surface from two grounded
sources, never invented: (a) LAW-CHANGE — the live source watch (app/watch.py)
recorded a `source_updates` row for a followed country after the user's
last-seen stamp (falling back to follow time), and (b) NEWS — a recent
`feed_items` row mentions the followed country, matched on the ingest-time
`country_iso` tag when present, else re-tagged via feed.tag_countries()
(whole-word / ISO-code / alias matching — no long-name substring guessing).

All stdlib, no API keys, no LLM. Matching the codebase's self-healing style,
`ensure_schema()` is idempotent and every public function is defensive: a
follow/alert failure must NEVER break the API — nothing here raises outward."""
from datetime import datetime, timezone

from .db import connect, connect_rw, country_index

_MAX_ALERTS = 50          # hard cap on the alerts list returned to the UI
_NEWS_WINDOW_DAYS = 14    # how far back a feed item still counts as "recent" news
_SCAN_ROWS = 400          # recent feed rows scanned per alerts call
_MAX_UPDATE_ROWS = 200    # recent source_updates rows considered per alerts call


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _norm_email(email):
    return (email or "").strip().lower()


def _names():
    """{ISO2 -> canonical KB country name} for labelling alerts/follows."""
    return {(c["iso2"] or "").upper(): c["name"] for c in country_index()}


def _resolve_iso(country):
    """Normalize a caller's country (ISO2 / ISO3 / exact name) to a KB ISO2, or
    None when it isn't a KB country — we never store a code we can't ground."""
    q = (country or "").strip()
    if not q:
        return None
    up, low = q.upper(), q.lower()
    for c in country_index():
        if ((c["iso2"] or "").upper() == up or (c["iso3"] or "").upper() == up
                or (c["name"] or "").lower() == low):
            return (c["iso2"] or "").upper()
    return None


# --- schema self-heal ---------------------------------------------------------
def ensure_schema():
    """Idempotently add the follows table to the KB (created out-of-band by
    scripts/build_db.py, so — as with watch/feed/history — we self-heal here)."""
    try:
        con = connect_rw()
        try:
            con.execute(
                "CREATE TABLE IF NOT EXISTS user_follows("
                "user_email TEXT, country_iso TEXT, followed_at TEXT, last_seen_at TEXT, "
                "PRIMARY KEY(user_email, country_iso))")
            con.commit()
        finally:
            con.close()
    except Exception:
        pass   # never raises outward — a broken follow store must not break startup


# --- write side ----------------------------------------------------------------
def follow(email, iso):
    """Start following a country. Accepts ISO2/ISO3/exact name; stores ISO2.
    Idempotent (re-follow keeps the original followed_at). Returns the stored
    ISO2, or None on invalid input / failure."""
    email = _norm_email(email)
    code = _resolve_iso(iso)
    if not email or not code:
        return None
    try:
        ensure_schema()
        con = connect_rw()
        try:
            con.execute(
                "INSERT OR IGNORE INTO user_follows(user_email,country_iso,followed_at,last_seen_at) "
                "VALUES(?,?,?,NULL)", (email, code, _now()))
            con.commit()
        finally:
            con.close()
        return code
    except Exception:
        return None


def unfollow(email, iso):
    """Stop following a country. Returns True if a follow row was removed."""
    email = _norm_email(email)
    code = _resolve_iso(iso) or (iso or "").strip().upper()
    if not email or not code:
        return False
    try:
        ensure_schema()
        con = connect_rw()
        try:
            cur = con.execute(
                "DELETE FROM user_follows WHERE user_email=? AND country_iso=?",
                (email, code))
            con.commit()
            return cur.rowcount > 0
        finally:
            con.close()
    except Exception:
        return False


def mark_seen(email):
    """Stamp last_seen_at=now on ALL of a user's follows (clears their current
    alerts). Returns the number of follow rows stamped (0 on failure)."""
    email = _norm_email(email)
    if not email:
        return 0
    try:
        ensure_schema()
        con = connect_rw()
        try:
            cur = con.execute(
                "UPDATE user_follows SET last_seen_at=? WHERE user_email=?",
                (_now(), email))
            con.commit()
            return cur.rowcount
        finally:
            con.close()
    except Exception:
        return 0


# --- read side (API) ------------------------------------------------------------
def _follow_rows(email):
    con = connect()
    try:
        return [dict(r) for r in con.execute(
            "SELECT user_email, country_iso, followed_at, last_seen_at "
            "FROM user_follows WHERE user_email=? ORDER BY followed_at, country_iso",
            (email,))]
    finally:
        con.close()


def _law_change_alerts(law_since, names):
    """source_updates rows for followed countries newer than each follow's
    last-seen (fallback: follow time). Timestamps are the codebase's uniform
    UTC ISO strings (watch._now / _now here), so string comparison is safe."""
    out = []
    if not law_since:
        return out
    try:
        con = connect()
        try:
            isos = sorted(law_since)
            qmarks = ",".join("?" for _ in isos)
            rows = con.execute(
                f"SELECT url, country_iso, authority, detected_at, note FROM source_updates "
                f"WHERE country_iso IN ({qmarks}) ORDER BY id DESC LIMIT ?",
                (*isos, _MAX_UPDATE_ROWS)).fetchall()
        finally:
            con.close()
        for r in rows:
            iso = (r["country_iso"] or "").upper()
            since = law_since.get(iso, "")
            det = r["detected_at"] or ""
            if since and det and det <= since:
                continue
            out.append({
                "iso": iso, "name": names.get(iso, iso), "kind": "law-change",
                "title": f"Monitored source changed: {names.get(iso, iso)}",
                "detail": " — ".join(x for x in ((r["authority"] or "").strip(),
                                                 (r["note"] or "").strip()) if x),
                "url": r["url"] or "", "detected_at": det,
            })
    except Exception:
        pass
    return out


def _news_alerts(news_since, names):
    """Recent feed_items mentioning a followed country. Prefers the ingest-time
    country_iso tag ('US|GB'); rows tagged empty mean 'no country' and are
    skipped; untagged legacy rows (NULL) are re-tagged via feed.tag_countries()
    (whole-word / ISO / alias — the same matcher the feed uses at ingest)."""
    out = []
    if not news_since:
        return out
    try:
        cutoff = datetime.now(timezone.utc).timestamp() - _NEWS_WINDOW_DAYS * 86400
        con = connect()
        try:
            cols = {r[1] for r in con.execute("PRAGMA table_info(feed_items)")}
            if not cols:
                return out   # feed table not built yet — no news signal
            have_tag = "country_iso" in cols
            sel = "source,title,url,summary,published_ts" + (",country_iso" if have_tag else "")
            rows = con.execute(
                f"SELECT {sel} FROM feed_items WHERE published_ts >= ? "
                "ORDER BY published_ts DESC, id DESC LIMIT ?",
                (cutoff, _SCAN_ROWS)).fetchall()
        finally:
            con.close()

        tagger = None
        try:
            from .feed import tag_countries as tagger   # lazy: follows must load even if feed can't
        except Exception:
            pass

        followed = set(news_since)
        for r in rows:
            raw = r["country_iso"] if have_tag else None
            if raw:
                isos = {t for t in raw.split("|") if t}
            elif raw is None and tagger is not None:
                isos = set(tagger(" ".join(((r["title"] or ""), (r["summary"] or "")))))
            else:
                isos = set()   # tagged '' = feed already determined "no country named"
            hits = isos & followed
            if not hits:
                continue
            ts = r["published_ts"] or 0.0
            det = datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(timespec="seconds")
            detail = " — ".join(x for x in ((r["source"] or "").strip(),
                                            (r["summary"] or "").strip()[:200]) if x)
            for iso in sorted(hits):
                since = news_since.get(iso, "")
                if since and det <= since:
                    continue   # already seen (mark_seen) — don't resurface
                out.append({
                    "iso": iso, "name": names.get(iso, iso), "kind": "news",
                    "title": r["title"] or "", "detail": detail,
                    "url": r["url"] or "", "detected_at": det,
                })
    except Exception:
        pass
    return out


def _gather(follows, names):
    """All current alerts for a set of follow rows, newest first, uncapped.
    Law-change gates on last_seen_at (fallback followed_at); news gates on
    last_seen_at only — a new follower should still see this week's stories."""
    law_since, news_since = {}, {}
    for f in follows:
        iso = (f.get("country_iso") or "").upper()
        if not iso:
            continue
        law_since[iso] = f.get("last_seen_at") or f.get("followed_at") or ""
        news_since[iso] = f.get("last_seen_at") or ""
    out = _law_change_alerts(law_since, names) + _news_alerts(news_since, names)
    out.sort(key=lambda a: a.get("detected_at") or "", reverse=True)
    return out


def list_follows(email):
    """The user's follows with live alert counts:
    [{iso, name, followed_at, alert_count}]. Empty list on any failure."""
    email = _norm_email(email)
    if not email:
        return []
    try:
        ensure_schema()
        follows = _follow_rows(email)
        if not follows:
            return []
        names = _names()
        counts = {}
        for a in _gather(follows, names):
            counts[a["iso"]] = counts.get(a["iso"], 0) + 1
        return [{"iso": f["country_iso"],
                 "name": names.get(f["country_iso"], f["country_iso"]),
                 "followed_at": f["followed_at"],
                 "alert_count": counts.get(f["country_iso"], 0)}
                for f in follows]
    except Exception:
        return []


def alerts(email, limit=_MAX_ALERTS):
    """Current alerts across all of a user's followed countries, newest first,
    capped at 50: [{iso, name, kind:'law-change'|'news', title, detail, url,
    detected_at}]. Empty list on any failure."""
    email = _norm_email(email)
    if not email:
        return []
    try:
        ensure_schema()
        follows = _follow_rows(email)
        if not follows:
            return []
        out = _gather(follows, _names())
        return out[:min(max(1, int(limit)), _MAX_ALERTS)]
    except Exception:
        return []
