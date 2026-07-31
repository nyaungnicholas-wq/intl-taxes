"""Per-user encrypted BYOK key store.

Stores each user's LLM API key ENCRYPTED at rest (crypto.encrypt / Fernet) plus a
non-secret last-4 hint and chosen model, keyed by (email, provider). A separate
user_llm_pref row records which provider is active. main.py's request middleware
calls `resolve(email)` to build the keyctx for the request.

Security invariants:
  - The raw key is encrypted before INSERT and only decrypted in `resolve`.
  - We NEVER return or log the raw key (set_key returns only a last-4 hint).
  - A key is only stored after llm.test_key validates it (a 429 quota-limited key
    is treated as valid — it's an authentic key).
"""
from datetime import datetime, timezone

from .db import connect, connect_rw
from . import llm
from . import crypto


def _now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def ensure_schema():
    """Create the BYOK tables if absent. Safe to call repeatedly."""
    con = connect_rw()
    try:
        con.execute(
            "CREATE TABLE IF NOT EXISTS user_api_keys("
            "email TEXT, provider TEXT, enc_key TEXT, key_hint TEXT, model TEXT, "
            "created_at TEXT, updated_at TEXT, PRIMARY KEY(email,provider))"
        )
        con.execute(
            "CREATE TABLE IF NOT EXISTS user_llm_pref("
            "email TEXT PRIMARY KEY, active_provider TEXT)"
        )
        con.commit()
    finally:
        con.close()


def _hint(raw_key) -> str:
    """Non-secret display hint: last 4 chars of the key."""
    s = raw_key or ""
    return s[-4:] if len(s) >= 4 else s


def set_key(email, provider, raw_key, model=None) -> dict:
    """Validate, encrypt, and store a user's key for a provider.

    Raises ValueError if the provider is unknown or the key fails validation.
    Returns {provider, key_hint, model, validated, rate_limited} — never the raw key.
    """
    if provider not in llm.PROVIDERS:
        raise ValueError(f"unknown provider '{provider}'")
    raw_key = (raw_key or "").strip()
    if not raw_key:
        raise ValueError("missing API key")
    model = (model or "").strip() or llm.DEFAULT_MODEL[provider]

    # Validate against the live provider. A 429 (quota) still means a real key.
    ok, info = llm.test_key(provider, raw_key, model)
    if not ok:
        raise ValueError(info.get("message") or "API key validation failed")

    enc = crypto.encrypt(raw_key)
    hint = _hint(raw_key)
    now = _now()

    con = connect_rw()
    try:
        # Preserve created_at on update.
        existing = con.execute(
            "SELECT created_at FROM user_api_keys WHERE email=? AND provider=?",
            (email, provider),
        ).fetchone()
        created_at = existing["created_at"] if existing else now
        con.execute(
            "INSERT INTO user_api_keys(email,provider,enc_key,key_hint,model,created_at,updated_at) "
            "VALUES(?,?,?,?,?,?,?) "
            "ON CONFLICT(email,provider) DO UPDATE SET "
            "enc_key=excluded.enc_key, key_hint=excluded.key_hint, model=excluded.model, "
            "updated_at=excluded.updated_at",
            (email, provider, enc, hint, model, created_at, now),
        )
        # If the user has no active provider yet, make this the active one.
        pref = con.execute(
            "SELECT active_provider FROM user_llm_pref WHERE email=?", (email,)
        ).fetchone()
        if not pref or not pref["active_provider"]:
            con.execute(
                "INSERT INTO user_llm_pref(email,active_provider) VALUES(?,?) "
                "ON CONFLICT(email) DO UPDATE SET active_provider=excluded.active_provider",
                (email, provider),
            )
        con.commit()
    finally:
        con.close()

    return {
        "provider": provider,
        "key_hint": hint,
        "model": model,
        "validated": True,
        "rate_limited": bool(info.get("rate_limited")),
    }


def _stored_rows(email) -> dict:
    """Map provider -> {key_hint, model} for the user's stored keys (read-only)."""
    out = {}
    try:
        con = connect()
    except Exception:
        return out
    try:
        rows = con.execute(
            "SELECT provider, key_hint, model FROM user_api_keys WHERE email=?", (email,)
        ).fetchall()
        for r in rows:
            out[r["provider"]] = {"key_hint": r["key_hint"], "model": r["model"]}
    except Exception:
        pass
    finally:
        con.close()
    return out


def list_keys(email) -> dict:
    """Return BYOK status for ALL providers plus the active one.

    {"providers": [{provider,label,connected,key_hint,model,models}, ...],
     "active": <provider or None>}
    """
    stored = _stored_rows(email)
    providers = []
    for p in llm.PROVIDERS:
        row = stored.get(p)
        providers.append({
            "provider": p,
            "label": llm.PROVIDER_LABELS[p],
            "connected": bool(row),
            "key_hint": row["key_hint"] if row else None,
            "model": row["model"] if row else None,
            "models": llm.SUGGESTED_MODELS[p],
        })
    return {"providers": providers, "active": get_active(email)}


def get_active(email):
    """Return the active provider string, or None."""
    try:
        con = connect()
    except Exception:
        return None
    try:
        row = con.execute(
            "SELECT active_provider FROM user_llm_pref WHERE email=?", (email,)
        ).fetchone()
        return row["active_provider"] if row and row["active_provider"] else None
    except Exception:
        return None
    finally:
        con.close()


def _connected_providers(con, email):
    """List of providers the user has stored keys for (read via given connection)."""
    rows = con.execute(
        "SELECT provider FROM user_api_keys WHERE email=?", (email,)
    ).fetchall()
    return [r["provider"] for r in rows]


def set_active(email, provider) -> dict:
    """Mark a connected provider active. Raises ValueError if it's not connected."""
    if provider not in llm.PROVIDERS:
        raise ValueError(f"unknown provider '{provider}'")
    con = connect_rw()
    try:
        connected = _connected_providers(con, email)
        if provider not in connected:
            raise ValueError(f"provider '{provider}' is not connected")
        con.execute(
            "INSERT INTO user_llm_pref(email,active_provider) VALUES(?,?) "
            "ON CONFLICT(email) DO UPDATE SET active_provider=excluded.active_provider",
            (email, provider),
        )
        con.commit()
    finally:
        con.close()
    return {"ok": True, "active": provider}


def delete_key(email, provider) -> dict:
    """Delete a provider's key. If it was active, fail over to another connected
    provider (or clear active). Returns {ok, active}."""
    con = connect_rw()
    try:
        con.execute(
            "DELETE FROM user_api_keys WHERE email=? AND provider=?", (email, provider)
        )
        pref = con.execute(
            "SELECT active_provider FROM user_llm_pref WHERE email=?", (email,)
        ).fetchone()
        active = pref["active_provider"] if pref else None
        if active == provider:
            remaining = _connected_providers(con, email)
            active = remaining[0] if remaining else None
            con.execute(
                "INSERT INTO user_llm_pref(email,active_provider) VALUES(?,?) "
                "ON CONFLICT(email) DO UPDATE SET active_provider=excluded.active_provider",
                (email, active),
            )
        con.commit()
    finally:
        con.close()
    return {"ok": True, "active": active}


# Org-wide fallback keys: a single key in backend/.env (or the settings table) lights
# up the WHOLE app for every user who hasn't set their own personal (BYOK) key. NVIDIA
# is first so `NVIDIA_API_KEY=nvapi-…` in backend/.env is all it takes to go live.
_GLOBAL_KEY_SETTINGS = [
    ("nvidia", "NVIDIA_API_KEY", "NVIDIA_MODEL"),
    ("openai", "OPENAI_API_KEY", "OPENAI_MODEL"),
    ("anthropic", "ANTHROPIC_API_KEY", "ANTHROPIC_MODEL"),
    ("gemini", "GEMINI_API_KEY", "GEMINI_MODEL"),
]


def _global_ctx():
    """Fallback LLM ctx from a global/org key in settings or backend/.env, used when a
    user has no personal BYOK key. Returns {provider,key,model} or None. Never raises."""
    try:
        from .config import get_setting
    except Exception:
        return None
    for prov, kname, mname in _GLOBAL_KEY_SETTINGS:
        try:
            k = get_setting(kname)
        except Exception:
            k = None
        if k:
            model = None
            try:
                model = get_setting(mname)
            except Exception:
                pass
            return {"provider": prov, "key": k, "model": model or llm.DEFAULT_MODEL.get(prov)}
    return None


def resolve(email):
    """Return the decrypted {provider, key, model} for the active provider.

    If there's no active provider but exactly one is connected, use it. Falls back to
    a global/org key (settings or backend/.env) when the user has none. Returns None
    only when nothing usable is configured."""
    stored = _stored_rows(email)
    if not stored:
        return _global_ctx()
    active = get_active(email)
    if active not in stored:
        # No (valid) active pref: only auto-pick if exactly one key exists.
        if len(stored) == 1:
            active = next(iter(stored))
        else:
            return _global_ctx()
    # Need the ciphertext, which _stored_rows omits — fetch it directly.
    try:
        con = connect()
    except Exception:
        return None
    try:
        row = con.execute(
            "SELECT enc_key, model FROM user_api_keys WHERE email=? AND provider=?",
            (email, active),
        ).fetchone()
    except Exception:
        return None
    finally:
        con.close()
    if not row or not row["enc_key"]:
        return None
    try:
        key = crypto.decrypt(row["enc_key"])
    except Exception:
        return None
    if not key:
        return None
    return {
        "provider": active,
        "key": key,
        "model": row["model"] or llm.DEFAULT_MODEL.get(active),
    }


def has_key(email) -> bool:
    """True iff the user has at least one stored key."""
    return bool(_stored_rows(email))
