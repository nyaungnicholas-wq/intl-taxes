"""App settings — read from the private DB `settings` table first, then env vars.

Lets the Gemini key + model live inside the private taxkb.db (chmod 600) instead
of a flat .env. Writes are done out-of-band (set-gemini-key.sh / `taxkb config`);
the app only reads.
"""
import os, sqlite3
from .db import db_path


def _load_dotenv():
    """Load backend/.env into os.environ (stdlib only; no python-dotenv).

    The app is often started by a runner (uvicorn/preview) that does NOT source
    backend/.env, so secrets placed there (GEMINI/NVIDIA/OpenAI/Anthropic keys,
    SMTP creds) were silently invisible → the app fell back to mock. Loading the
    file here means a key in backend/.env "just works". Real environment variables
    ALWAYS win (we never override an already-set var)."""
    try:
        here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # backend/
        path = os.path.join(here, ".env")
        if not os.path.exists(path):
            return
        with open(path, "r") as fh:
            for raw in fh:
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and k not in os.environ:
                    os.environ[k] = v
    except Exception:
        pass


_load_dotenv()

# Settings that a per-request BYOK context can override (Bring-Your-Own-Key).
_CTX_OVERRIDABLE = {"GEMINI_API_KEY", "GEMINI_MODEL"}


def _byok_override(key):
    """When the current request's BYOK context selects the Gemini provider, that
    user's own key/model take precedence over any global setting — so the whole
    shared Gemini pipeline (answers, memo, QC) transparently uses the caller's
    key without those modules needing to know about BYOK. Returns None to defer
    to the normal DB/env lookup (lazy import keeps this safe at any load order)."""
    if key not in _CTX_OVERRIDABLE:
        return None
    try:
        from . import keyctx
        ctx = keyctx.get_ctx()
    except Exception:
        return None
    if not ctx or ctx.get("provider") != "gemini" or not ctx.get("key"):
        return None
    if key == "GEMINI_API_KEY":
        return ctx.get("key")
    return ctx.get("model")  # GEMINI_MODEL; None → falls through to normal lookup


def _is_truthy(v) -> bool:
    return str(v or "").strip().lower() in ("1", "true", "yes", "on")


# Hosts that mean "this server is only reachable from the local machine". A dev-auth
# OTP leak is only tolerable when the API cannot be reached from the network at all.
_LOCAL_HOSTS = {"127.0.0.1", "::1", "localhost", "0.0.0.0", "::"}
# NB: 0.0.0.0 / :: are all-interfaces binds and are NOT loopback — they are deliberately
# EXCLUDED below so binding to them can never satisfy the "local" test.
_LOOPBACK_HOSTS = {"127.0.0.1", "::1", "localhost"}


def _effectively_local() -> bool:
    """True only when the app is provably confined to the local machine, via EITHER:
      • an explicit operator opt-in  TAXLENS_LOCAL=1  (the intended local-dev signal), OR
      • a host-binding env var (TAXLENS_HOST / HOST / UVICORN_HOST) that is a loopback
        address — i.e. the server is not reachable off-box.
    A missing/unset host is treated as NON-local (fail-closed): production deployments
    routinely leave HOST unset behind a proxy, so absence must never imply local. An
    all-interfaces bind (0.0.0.0 / ::) is explicitly non-loopback and never qualifies."""
    if _is_truthy(os.environ.get("TAXLENS_LOCAL")):
        return True
    for var in ("TAXLENS_HOST", "HOST", "UVICORN_HOST"):
        host = str(os.environ.get(var, "") or "").strip().lower()
        if host and host in _LOOPBACK_HOSTS:
            return True
    return False


def dev_auth_enabled() -> bool:
    """Explicit, OFF-BY-DEFAULT opt-in that lets /api/auth/request-code return the 2FA code
    in the response when no SMTP is configured — for LOCAL DEV ONLY so the owner isn't locked
    out before email is set up. NEVER enable on any reachable deployment: it turns login into
    a no-secret bypass.

    HARD GUARD (defense against a stray env var flipping a real deployment into OTP-leaking
    bypass mode): returns True ONLY when BOTH hold —
      1. TAXLENS_DEV_AUTH is an explicit truthy flag, AND
      2. the app is effectively local (`_effectively_local()`): an explicit TAXLENS_LOCAL=1,
         or a loopback host binding. A lone TAXLENS_DEV_AUTH is NOT enough.
    So even if TAXLENS_DEV_AUTH somehow leaks into a production environment, the bypass stays
    OFF unless the operator ALSO declared the box local — which they wouldn't in production.

    Read from the ENVIRONMENT ONLY — never from the DB `settings` table. Otherwise an
    insider with DB write access (or a loosened /api/admin/settings) could flip the 2FA
    bypass without touching the filesystem. Env requires shell access to the host."""
    return _is_truthy(os.environ.get("TAXLENS_DEV_AUTH")) and _effectively_local()


def get_setting(key, default=None):
    ov = _byok_override(key)
    if ov:
        return ov
    try:
        con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True)
        try:
            row = con.execute("SELECT value FROM settings WHERE key=?", (key,)).fetchone()
        finally:
            con.close()
        if row and row[0]:
            return row[0]
    except Exception:
        pass  # table missing / locked → fall back to env
    return os.environ.get(key, default)
