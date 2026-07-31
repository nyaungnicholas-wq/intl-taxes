"""Encryption-at-rest for per-user BYOK API keys (Fernet / AES-128-CBC + HMAC).

User-supplied LLM API keys must never sit in the DB in plaintext: a DB leak would
hand an attacker working OpenAI/Anthropic/Gemini keys. We encrypt them with Fernet
before storing (apikeys.set_key) and decrypt only at call time (apikeys.resolve).

Secret resolution (deterministic, per-deployment):
  1. env TAXLENS_KEY_SECRET   — preferred for prod (set out-of-band, never in git).
  2. <repo>/db/.key_secret    — auto-created random 32-byte secret (base64) on first
                                use, mode 0600, so dev works out-of-the-box. The whole
                                db/ dir is gitignored; we also gitignore the file
                                explicitly. Rotating/deleting this file invalidates all
                                stored ciphertexts (they'd no longer decrypt).

The Fernet key is derived from the secret with scrypt (a memory-hard KDF) so a weak
secret resists offline brute-force. A legacy SHA-256-derived key is kept for
decrypt-only backward compatibility (via MultiFernet), so any key stored before the
upgrade still decrypts; re-saving a key rewrites it under scrypt.
"""
import os
import sys
import base64
import hashlib
import functools

from .db import db_path

# db/ lives next to taxkb.db; the secret file rides alongside it (gitignored dir).
_SECRET_FILE = os.path.join(os.path.dirname(db_path()), ".key_secret")
_ENV_VAR = "TAXLENS_KEY_SECRET"

try:
    from cryptography.fernet import Fernet, MultiFernet, InvalidToken  # type: ignore
    from cryptography.hazmat.primitives.kdf.scrypt import Scrypt  # type: ignore
    _HAVE_CRYPTO = True
except Exception:  # pragma: no cover - import guard
    Fernet = None  # type: ignore
    MultiFernet = None  # type: ignore
    Scrypt = None  # type: ignore
    InvalidToken = Exception  # type: ignore
    _HAVE_CRYPTO = False

# scrypt KDF work factor + a fixed application salt. The per-deployment entropy is the
# SECRET; scrypt's memory-hard cost makes a low-entropy secret far harder to brute-force
# offline than the previous bare SHA-256. Derivation is cached (runs once per process).
_SCRYPT_SALT = b"taxlens-byok-kdf-v2"
_SCRYPT_N, _SCRYPT_R, _SCRYPT_P = 2 ** 14, 8, 1


def _derive_scrypt(secret: bytes) -> bytes:
    raw = Scrypt(salt=_SCRYPT_SALT, length=32, n=_SCRYPT_N, r=_SCRYPT_R, p=_SCRYPT_P).derive(secret)
    return base64.urlsafe_b64encode(raw)


def _derive_legacy(secret: bytes) -> bytes:
    # Legacy bare-SHA-256 derivation — kept ONLY so ciphertext written before the scrypt
    # upgrade still decrypts (via MultiFernet). New ciphertext always uses scrypt.
    return base64.urlsafe_b64encode(hashlib.sha256(secret).digest())


def _resolve_secret_bytes():
    """Return the raw secret as bytes, creating the dev secret file if needed.
    Returns None only if no secret can be resolved AND none can be created."""
    env = os.environ.get(_ENV_VAR)
    if env:
        return env.encode("utf-8")
    # Fall back to (or bootstrap) the per-deployment secret file.
    try:
        if os.path.exists(_SECRET_FILE):
            with open(_SECRET_FILE, "rb") as fh:
                data = fh.read().strip()
            if data:
                return data
        # Create a fresh random secret (32 bytes, base64-encoded text) at 0600.
        os.makedirs(os.path.dirname(_SECRET_FILE), exist_ok=True)
        secret = base64.urlsafe_b64encode(os.urandom(32))
        # Write with restrictive perms from the start (umask-safe).
        fd = os.open(_SECRET_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, secret)
        finally:
            os.close(fd)
        try:
            os.chmod(_SECRET_FILE, 0o600)
        except OSError:
            pass
        return secret
    except Exception:
        return None


@functools.lru_cache(maxsize=1)
def _fernet():
    """Build (and cache) the MultiFernet from the resolved secret.

    Encryption uses the scrypt-derived key (strong KDF). Decryption tries scrypt first,
    then the legacy SHA-256 key, so ciphertext written before the upgrade still decrypts.
    Returns None when crypto is unavailable or no secret could be resolved."""
    if not _HAVE_CRYPTO:
        return None
    secret = _resolve_secret_bytes()
    if not secret:
        return None
    if os.environ.get(_ENV_VAR) and len(secret) < 24:
        print("[crypto] WARNING: TAXLENS_KEY_SECRET is weak (<24 bytes). Use 32+ random bytes "
              "(e.g. `openssl rand -base64 32`) — BYOK key encryption is only as strong as this secret.",
              file=sys.stderr)
    try:
        # encrypt() uses key[0] (scrypt); decrypt() tries key[0] then key[1] (legacy).
        return MultiFernet([Fernet(_derive_scrypt(secret)), Fernet(_derive_legacy(secret))])
    except Exception:
        return None


def available() -> bool:
    """True iff the cryptography lib is importable AND a secret is resolvable —
    i.e. encrypt/decrypt will actually work. apikeys/main can gate BYOK on this."""
    return _fernet() is not None


def encrypt(plaintext: str) -> str:
    """Encrypt a plaintext API key to a url-safe Fernet token (str)."""
    f = _fernet()
    if f is None:
        raise RuntimeError("encryption unavailable (cryptography missing or no secret)")
    token = f.encrypt((plaintext or "").encode("utf-8"))
    return token.decode("utf-8")


def decrypt(token: str) -> str:
    """Decrypt a Fernet token back to the plaintext API key (str)."""
    f = _fernet()
    if f is None:
        raise RuntimeError("encryption unavailable (cryptography missing or no secret)")
    plain = f.decrypt((token or "").encode("utf-8"))
    return plain.decode("utf-8")
