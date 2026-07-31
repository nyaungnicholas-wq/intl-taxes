"""Per-user personalization + lightweight 'own brain' memory (V2, C2 §2).

Two tables in the read-write side of taxkb.db:
  * user_profile — one row per signed-in email (name/role/jurisdictions/reading level/onboarded).
  * user_memory  — a rolling log of recent topics the user touched (kind + short content),
                   capped per user so it can never grow unbounded.

Everything is self-healing: ensure_schema() is idempotent and every accessor calls it, so a
fresh DB (or a restart before startup wiring runs) still works. All SQL is parametrized; no
secrets are ever stored here. Mirrors auth.py's connect()/connect_rw() + _now() style.
"""
import json
from datetime import datetime, timezone
from .db import connect, connect_rw

# How many memory rows we retain per user. Keeps the table (and any prompt built from it)
# bounded — recall()/personalization_context() only ever look at the newest handful.
MEMORY_CAP = 50

# Fields update_profile() will accept from a caller. Anything else is silently ignored so a
# client can never write arbitrary columns (e.g. created_at) or inject unknown keys.
_ALLOWED_FIELDS = {"display_name", "role_title", "jurisdictions", "reading_default"}
_VALID_READING = {"plain", "pro"}

# Lean context budget (prime principle — minimize LLM intake). personalization_context() is
# hard-capped to this many characters before it ever reaches a prompt.
_CTX_MAX = 600


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _default_name(email):
    """Friendly fallback display name = the local-part of the email, title-cased on
    separators (jane.doe@example.com -> 'Jane Doe'). Empty-safe."""
    email = (email or "").strip()
    local = email.split("@", 1)[0] if "@" in email else email
    if not local:
        return "there"
    parts = [p for p in local.replace(".", " ").replace("_", " ").replace("-", " ").split() if p]
    return " ".join(w[:1].upper() + w[1:] for w in parts) if parts else local


def ensure_schema():
    """Create the two tables if absent. Idempotent — safe to call on every startup and from
    every accessor (cheap CREATE TABLE IF NOT EXISTS). Uses connect_rw so WAL is ensured."""
    con = connect_rw()
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS user_profile("
            " email TEXT PRIMARY KEY,"
            " display_name TEXT,"
            " role_title TEXT,"
            " jurisdictions TEXT,"          # JSON array text
            " reading_default TEXT,"
            " onboarded INTEGER DEFAULT 0,"
            " extras TEXT,"                 # JSON blob for future fields
            " created_at TEXT,"
            " updated_at TEXT)"
        )
        con.execute(
            "CREATE TABLE IF NOT EXISTS user_memory("
            " id INTEGER PRIMARY KEY AUTOINCREMENT,"
            " email TEXT,"
            " kind TEXT,"
            " content TEXT,"
            " created_at TEXT)"
        )
        con.execute("CREATE INDEX IF NOT EXISTS idx_user_memory_email ON user_memory(email, id)")
        con.commit()
    finally:
        con.close()


def _norm_email(email):
    return (email or "").strip().lower()


def _loads_jurisdictions(raw):
    """Parse the stored JSON text back to a list[str]; tolerant of NULL / bad data."""
    if not raw:
        return []
    try:
        val = json.loads(raw)
        return [str(x) for x in val if isinstance(x, (str, int, float)) and str(x).strip()] if isinstance(val, list) else []
    except Exception:
        return []


def get_profile(email):
    """Return the user's profile as a dict, filling sane defaults when the row is absent.
    Never raises. Defaults: display_name from the email local-part, role_title "",
    jurisdictions [], reading_default "pro", onboarded False."""
    ensure_schema()
    em = _norm_email(email)
    con = connect()
    try:
        r = con.execute(
            "SELECT email, display_name, role_title, jurisdictions, reading_default, onboarded, extras "
            "FROM user_profile WHERE email=?", (em,)
        ).fetchone()
    finally:
        con.close()
    if not r:
        return {
            "email": em,
            "display_name": _default_name(em),
            "role_title": "",
            "jurisdictions": [],
            "reading_default": "pro",
            "onboarded": False,
        }
    reading = r["reading_default"] if r["reading_default"] in _VALID_READING else "pro"
    return {
        "email": r["email"],
        "display_name": (r["display_name"] or "").strip() or _default_name(em),
        "role_title": r["role_title"] or "",
        "jurisdictions": _loads_jurisdictions(r["jurisdictions"]),
        "reading_default": reading,
        "onboarded": bool(r["onboarded"]),
    }


def update_profile(email, **fields):
    """Upsert whitelisted profile fields and return the fresh profile dict.

    Whitelist = display_name / role_title / jurisdictions / reading_default. jurisdictions is
    coerced to a JSON array of strings; reading_default is clamped to plain|pro. Unknown keys
    are ignored. Parametrized upsert; onboarded/created_at are managed here, not by the client."""
    ensure_schema()
    em = _norm_email(email)
    # Start from the current stored state so a partial patch doesn't clobber other columns.
    cur = get_profile(em)
    patch = {k: v for k, v in fields.items() if k in _ALLOWED_FIELDS}

    display_name = patch.get("display_name", cur["display_name"])
    display_name = (str(display_name).strip() or _default_name(em))[:120]

    role_title = patch.get("role_title", cur["role_title"])
    role_title = str(role_title or "").strip()[:120]

    if "jurisdictions" in patch:
        raw = patch["jurisdictions"]
        if isinstance(raw, str):
            raw = [raw]
        jur = [str(x).strip()[:40] for x in (raw or []) if str(x).strip()][:20]
    else:
        jur = cur["jurisdictions"]
    jurisdictions_json = json.dumps(jur, ensure_ascii=False)

    reading = patch.get("reading_default", cur["reading_default"])
    reading = reading if reading in _VALID_READING else cur["reading_default"]

    now = _now()
    con = connect_rw()
    try:
        con.execute(
            "INSERT INTO user_profile(email, display_name, role_title, jurisdictions, reading_default, "
            "onboarded, extras, created_at, updated_at) VALUES(?,?,?,?,?,0,NULL,?,?) "
            "ON CONFLICT(email) DO UPDATE SET display_name=excluded.display_name, "
            "role_title=excluded.role_title, jurisdictions=excluded.jurisdictions, "
            "reading_default=excluded.reading_default, updated_at=excluded.updated_at",
            (em, display_name, role_title, jurisdictions_json, reading, now, now),
        )
        con.commit()
    finally:
        con.close()
    return get_profile(em)


def set_onboarded(email, val=True):
    """Mark (or unmark) the onboarding tour as completed. Creates the row if needed."""
    ensure_schema()
    em = _norm_email(email)
    now = _now()
    flag = 1 if val else 0
    con = connect_rw()
    try:
        con.execute(
            "INSERT INTO user_profile(email, display_name, reading_default, onboarded, created_at, updated_at) "
            "VALUES(?,?, 'pro', ?, ?, ?) "
            "ON CONFLICT(email) DO UPDATE SET onboarded=excluded.onboarded, updated_at=excluded.updated_at",
            (em, _default_name(em), flag, now, now),
        )
        con.commit()
    finally:
        con.close()
    return {"email": em, "onboarded": bool(val)}


def remember(email, kind, content):
    """Append a short memory row (a topic the user touched) and trim to the newest MEMORY_CAP
    rows for that user. content is truncated defensively; empty content is ignored."""
    ensure_schema()
    em = _norm_email(email)
    content = str(content or "").strip()[:280]
    if not content:
        return
    kind = str(kind or "note").strip()[:40] or "note"
    con = connect_rw()
    try:
        con.execute(
            "INSERT INTO user_memory(email, kind, content, created_at) VALUES(?,?,?,?)",
            (em, kind, content, _now()),
        )
        # Keep only the newest MEMORY_CAP rows for this user (bounded 'brain').
        con.execute(
            "DELETE FROM user_memory WHERE email=? AND id NOT IN ("
            "SELECT id FROM user_memory WHERE email=? ORDER BY id DESC LIMIT ?)",
            (em, em, MEMORY_CAP),
        )
        con.commit()
    finally:
        con.close()


def recall(email, limit=8):
    """Return the most recent memory rows (newest first) as dicts {kind, content, created_at}."""
    ensure_schema()
    em = _norm_email(email)
    try:
        limit = max(1, min(int(limit), MEMORY_CAP))
    except Exception:
        limit = 8
    con = connect()
    try:
        rows = con.execute(
            "SELECT kind, content, created_at FROM user_memory WHERE email=? ORDER BY id DESC LIMIT ?",
            (em, limit),
        ).fetchall()
    finally:
        con.close()
    return [dict(r) for r in rows]


def personalization_context(email):
    """A LEAN (<=600 char) one-liner describing the signed-in user, for prepending to LLM
    prompts. Empty-safe (an unknown user still yields a valid, short line). Never raises."""
    p = get_profile(email)
    name = p["display_name"] or "there"
    role = p["role_title"]
    who = f"{name} ({role})" if role else name
    parts = [f"Signed-in user: {who}."]
    if p["jurisdictions"]:
        parts.append("Focus jurisdictions: " + ", ".join(p["jurisdictions"][:6]) + ".")
    parts.append(f"Prefers {'plain' if p['reading_default'] == 'plain' else 'pro'} explanations.")
    topics = []
    seen = set()
    for m in recall(email, limit=8):
        c = (m.get("content") or "").strip()
        key = c.lower()
        if c and key not in seen:
            seen.add(key)
            topics.append(c)
        if len(topics) >= 5:
            break
    if topics:
        parts.append("Recent topics: " + "; ".join(topics) + ".")
    ctx = " ".join(parts)
    if len(ctx) > _CTX_MAX:
        ctx = ctx[: _CTX_MAX - 1].rstrip() + "…"   # trim + ellipsis
    return ctx


def greeting(email):
    """A short personalized greeting for the assistant dock's empty state."""
    p = get_profile(email)
    name = (p["display_name"] or "").split(" ")[0] if p["display_name"] else "there"
    role = p["role_title"]
    if role:
        return f"Welcome back, {name}. Ready to dig into {role.split(',')[0].strip().lower() or 'your'} tax questions?"
    return f"Welcome back, {name}. Ask me anything — every answer is grounded in your sources and cited."


# Why an AI-skeptical ORG tax professional can trust TaxLens. Rendered read-only in the
# onboarding tour and the dock's "Why you can trust this" panel — grounded facts, not marketing.
TRUST_POINTS = [
    {
        "title": "Grounded in your sources only",
        "body": "Every answer is built from your private tax knowledge base — not the model's memory. "
                "If it isn't in your sources, TaxLens says so instead of guessing.",
    },
    {
        "title": "Clickable citations on every claim",
        "body": "Each figure and statement links back to the exact source it came from, so you can "
                "verify it yourself in one click — the way you'd check a colleague's work.",
    },
    {
        "title": "Corroboration and verified tiers",
        "body": "Claims are marked by how well they hold up: corroborated across multiple sources, "
                "single-source, or verified. You see the strength of the evidence, not just an answer.",
    },
    {
        "title": '"Not in your sources" beats a confident guess',
        "body": "When the knowledge base doesn't cover something, TaxLens tells you plainly rather than "
                "inventing a code, figure, or rule. No hallucinated citations.",
    },
    {
        "title": "Honest about the AI state",
        "body": "You always see whether a live model answered (live), fell back to a deterministic "
                "result (degraded), or ran with no key at all (mock) — never a false sense of magic.",
    },
    {
        "title": "Not tax advice",
        "body": "TaxLens is a research and drafting aid for tax professionals. It surfaces and explains "
                "your sources; the professional judgment — and the sign-off — stays yours.",
    },
    {
        "title": "You approve every agent action",
        "body": "The action agent proposes steps and waits — it never writes, sends, or changes anything "
                "until you review the step and approve it. Nothing happens behind your back.",
    },
]
