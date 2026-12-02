"""company-email-gated auth with admin/dev roles.

Login is allowlist-based: an email can sign in only if it's in the `users` table
(which only company-domain emails may be added to). Passwordless internal login —
fine for a private internal tool; for production use magic-link or SSO.
"""
import os
import secrets
import hashlib
import hmac
from datetime import datetime, timezone, timedelta
from .db import connect, connect_rw

# Company email domains that may sign in and be added to the allowlist. Set
# TAXLENS_ORG_DOMAINS (comma-separated) as a deployment secret so the real domains
# never live in the public repo. Unset or empty means owner accounts only.
ORG_DOMAINS = frozenset(
    d.strip().lower().lstrip("@")
    for d in os.environ.get("TAXLENS_ORG_DOMAINS", "").split(",")
    if d.strip()
)

# Break-glass owner accounts: the only non-company emails permitted to sign in. This
# exists so the original owner isn't locked out by the invite-only gate; it is NOT a
# general escape hatch — admins still cannot add non-company users (see add_user).
# Override with TAXLENS_OWNER_EMAILS (comma-separated) when running your own copy.
OWNER_EMAILS = frozenset(
    e.strip().lower()
    for e in os.environ.get("TAXLENS_OWNER_EMAILS", "nyaungnicholas@gmail.com").split(",")
    if e.strip()
)

SESSION_TTL = timedelta(hours=24)   # tokens expire after 24h (CRITICAL-2 fix)
AUDIT_RETENTION_DAYS = 90
CODE_TTL = timedelta(minutes=10)    # 2FA code validity
MAX_CODE_ATTEMPTS = 5               # lockout after 5 wrong guesses


def _hash_code(code: str) -> str:
    return hashlib.sha256((code or "").encode()).hexdigest()


def _hash_token(token: str) -> str:
    """Session tokens are stored HASHED at rest (like pending_codes.code_hash). A read of
    the sessions table — e.g. via the admin /api/dev/sql console or direct DB file access —
    then yields no usable bearer token. The raw token is returned to the client once and
    only ever exists in transit / the caller's storage."""
    return hashlib.sha256((token or "").encode()).hexdigest()


def _is_hashed(t):
    return bool(t) and len(t) == 64 and all(c in "0123456789abcdef" for c in t.lower())


def ensure_tokens_hashed():
    """One-time, idempotent migration: hash any RAW session tokens left over from before
    tokens were stored hashed, so existing logins survive the change rather than being
    invalidated on the next restart. Safe to run on every startup (skips already-hashed)."""
    con = connect_rw()
    try:
        for r in con.execute("SELECT token FROM sessions").fetchall():
            t = r["token"]
            if t and not _is_hashed(t):
                con.execute("UPDATE sessions SET token=? WHERE token=?", (_hash_token(t), t))
        con.commit()
    finally:
        con.close()


def _make_session(con, email, role):
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + SESSION_TTL).isoformat(timespec="seconds")
    con.execute("INSERT INTO sessions(token,email,role,created_at,expires_at) VALUES(?,?,?,?,?)",
                (_hash_token(token), email, role, _now(), expires))
    return token


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


import re as _re
# A single, well-formed mailbox. Guards the domain check below against multi-"@"
# trickery like "owner@gmail.com@example.com" whose LAST label is a company domain but
# which is NOT a genuine company address (rsplit on the last "@" would wrongly pass it).
_EMAIL_RE = _re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]+$")


def _valid_email(email: str) -> bool:
    """Exactly one @, no whitespace, a dotted domain, length-capped (RFC 5321)."""
    return bool(email) and len(email) <= 254 and email.count("@") == 1 and bool(_EMAIL_RE.match(email))


def is_org_email(email: str) -> bool:
    email = (email or "").strip().lower()
    if not _valid_email(email):
        return False
    return email.rsplit("@", 1)[-1] in ORG_DOMAINS


def is_allowed_email(email: str) -> bool:
    """Who may hold a session at all: company domains, plus the break-glass owner(s).

    Defense-in-depth — enforced at every sign-in step, not just at add-user time,
    so a stray non-company row (e.g. an owner-override insert) can never sign in.
    """
    email = (email or "").strip().lower()
    return is_org_email(email) or email in OWNER_EMAILS


def get_user(email: str):
    con = connect()
    try:
        r = con.execute("SELECT email, role FROM users WHERE email=?", ((email or "").strip().lower(),)).fetchone()
    finally:
        con.close()
    return dict(r) if r else None


def login(email: str):
    """Return a session dict if the email is allowlisted, else None."""
    email = (email or "").strip().lower()
    if not is_allowed_email(email):
        return None   # non-company (and non-owner) can never sign in, even if listed
    user = get_user(email)
    if not user:
        return None
    token = secrets.token_urlsafe(32)
    now = datetime.now(timezone.utc)
    expires = (now + SESSION_TTL).isoformat(timespec="seconds")
    cutoff = (now - timedelta(days=AUDIT_RETENTION_DAYS)).isoformat(timespec="seconds")
    con = connect_rw()
    try:
        con.execute("INSERT INTO sessions(token,email,role,created_at,expires_at) VALUES(?,?,?,?,?)",
                    (_hash_token(token), email, user["role"], _now(), expires))
        con.execute("INSERT INTO audit_log(ts,email,action,detail) VALUES(?,?,?,?)",
                    (_now(), email, "login", ""))
        # housekeeping: drop expired sessions + aged audit rows
        con.execute("DELETE FROM sessions WHERE expires_at IS NULL OR expires_at < ?", (_now(),))
        con.execute("DELETE FROM audit_log WHERE ts < ?", (cutoff,))
        con.commit()
    finally:
        con.close()
    return {"token": token, "email": email, "role": user["role"]}


# ---- Guest access (public demo) ----
# Off unless TAXLENS_GUEST is truthy. A guest gets a short, anonymous session with
# role "guest": every require_role("admin"/"dev") route rejects it, and it never
# touches the users table, so it cannot be promoted or listed by admins.
GUEST_TTL = timedelta(hours=4)


def guest_enabled() -> bool:
    return (os.environ.get("TAXLENS_GUEST") or "").strip().lower() in ("1", "true", "yes", "on")


def guest_login():
    """Mint an anonymous guest session. Callers must check guest_enabled() first."""
    email = f"guest-{secrets.token_hex(8)}@guest.invalid"
    token = secrets.token_urlsafe(32)
    expires = (datetime.now(timezone.utc) + GUEST_TTL).isoformat(timespec="seconds")
    con = connect_rw()
    try:
        con.execute("INSERT INTO sessions(token,email,role,created_at,expires_at) VALUES(?,?,?,?,?)",
                    (_hash_token(token), email, "guest", _now(), expires))
        con.execute("DELETE FROM sessions WHERE expires_at IS NULL OR expires_at < ?", (_now(),))
        _purge_expired_guest_data(con)
        con.commit()
    finally:
        con.close()
    return {"token": token, "email": email, "role": "guest"}


def _guest_owned(col: str) -> str:
    """SQL condition: `col` belongs to a guest who no longer has any session row."""
    return f"{col} LIKE 'guest-%@guest.invalid' AND {col} NOT IN (SELECT email FROM sessions)"


def _purge_expired_guest_data(con):
    """Drop rows owned by guests whose sessions are gone (expired sessions are deleted first)."""
    tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "messages" in tables and "conversations" in tables:
        con.execute(f"DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE {_guest_owned('email')})")
    for t in ("conversations", "user_profile", "user_memory", "user_api_keys", "user_llm_pref", "user_follows"):
        if t not in tables:
            continue
        cols = {r[1] for r in con.execute(f'PRAGMA table_info("{t}")')}
        col = "email" if "email" in cols else "user_email" if "user_email" in cols else None
        if col:
            con.execute(f'DELETE FROM "{t}" WHERE {_guest_owned(col)}')


def session(token: str):
    if not token:
        return None
    con = connect()
    try:
        r = con.execute("SELECT email, role, expires_at FROM sessions WHERE token=?", (_hash_token(token),)).fetchone()
    finally:
        con.close()
    if not r or not r["expires_at"] or r["expires_at"] < _now():
        return None   # missing or expired
    return {"email": r["email"], "role": r["role"]}


def logout(token: str):
    if not token:
        return
    con = connect_rw()
    try:
        con.execute("DELETE FROM sessions WHERE token=?", (_hash_token(token),))
        con.commit()
    finally:
        con.close()


def audit(email: str, action: str, detail: str = ""):
    con = connect_rw()
    try:
        con.execute("INSERT INTO audit_log(ts,email,action,detail) VALUES(?,?,?,?)",
                    (_now(), email, action, detail))
        con.commit()
    finally:
        con.close()


# --- 2FA email codes ---
def request_code(email: str):
    """If the email is allowlisted, mint a fresh single-use code. Returns {allowed, code?}.
    The code is returned to the CALLER only (to email or, in dev mode, surface) — never logged."""
    email = (email or "").strip().lower()
    if not is_allowed_email(email):
        return {"allowed": False}   # invite-only gate (owner break-glass aside)
    user = get_user(email)
    if not user:
        return {"allowed": False}
    code = f"{secrets.randbelow(1_000_000):06d}"   # 6-digit, CSPRNG
    expires = (datetime.now(timezone.utc) + CODE_TTL).isoformat(timespec="seconds")
    con = connect_rw()
    try:
        # one valid code per email at a time (replaces any prior, resets attempts)
        con.execute("INSERT INTO pending_codes(email,code_hash,expires_at,attempts,created_at) "
                    "VALUES(?,?,?,0,?) ON CONFLICT(email) DO UPDATE SET "
                    "code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, created_at=excluded.created_at",
                    (email, _hash_code(code), expires, _now()))
        con.execute("INSERT INTO audit_log(ts,email,action,detail) VALUES(?,?,?,?)",
                    (_now(), email, "code_requested", ""))   # NB: never store the code
        con.commit()
    finally:
        con.close()
    return {"allowed": True, "code": code}


def verify_code(email: str, code: str):
    """Verify a code → on success delete it (single-use) and issue a session in the same txn."""
    email = (email or "").strip().lower()
    if not is_allowed_email(email):
        return {"ok": False, "reason": "invalid_or_expired"}   # invite-only gate
    con = connect_rw()
    try:
        r = con.execute("SELECT code_hash, expires_at, attempts FROM pending_codes WHERE email=?", (email,)).fetchone()
        if not r or r["expires_at"] < _now():
            return {"ok": False, "reason": "invalid_or_expired"}
        if r["attempts"] >= MAX_CODE_ATTEMPTS:
            con.execute("DELETE FROM pending_codes WHERE email=?", (email,))
            con.commit()
            return {"ok": False, "reason": "locked"}
        if not hmac.compare_digest(r["code_hash"], _hash_code(code)):   # timing-safe
            con.execute("UPDATE pending_codes SET attempts=attempts+1 WHERE email=?", (email,))
            con.commit()
            return {"ok": False, "reason": "wrong"}
        # success → consume the code and issue a session atomically
        user = get_user(email)
        if not user:
            con.execute("DELETE FROM pending_codes WHERE email=?", (email,))
            con.commit()
            return {"ok": False, "reason": "invalid_or_expired"}
        con.execute("DELETE FROM pending_codes WHERE email=?", (email,))
        token = _make_session(con, email, user["role"])
        con.execute("INSERT INTO audit_log(ts,email,action,detail) VALUES(?,?,?,?)", (_now(), email, "login", "2fa"))
        con.commit()
        return {"ok": True, "token": token, "email": email, "role": user["role"]}
    finally:
        con.close()


# --- allowlist management (used by the CLI and the admin console) ---
def add_user(email: str, role: str = "dev", added_by: str = "cli"):
    email = (email or "").strip().lower()
    if not is_org_email(email):
        raise ValueError(f"{email!r} is not on an allowed company email domain")
    if role not in ("admin", "dev"):
        raise ValueError("role must be 'admin' or 'dev'")
    con = connect_rw()
    try:
        con.execute("INSERT INTO users(email,role,added_at,added_by) VALUES(?,?,?,?) "
                    "ON CONFLICT(email) DO UPDATE SET role=excluded.role", (email, role, _now(), added_by))
        con.commit()
    finally:
        con.close()
    return {"email": email, "role": role}


def remove_user(email: str):
    con = connect_rw()
    try:
        con.execute("DELETE FROM users WHERE email=?", ((email or "").strip().lower(),))
        con.execute("DELETE FROM sessions WHERE email=?", ((email or "").strip().lower(),))
        con.commit()
    finally:
        con.close()


def list_users():
    con = connect()
    try:
        return [dict(r) for r in con.execute("SELECT email, role, added_at, added_by FROM users ORDER BY role, email")]
    finally:
        con.close()
