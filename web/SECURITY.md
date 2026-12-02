# TaxLens — Security Audit & Remediation (2026-06-29)

Full audit performed on the allowlist-gated auth, backend, and frontend. Threat model:
an internal, currently localhost-only tool (CORS locked to localhost, DB `chmod 600`).

## ✅ Fixed 2026-06-30 — secrets-at-rest in the DB
| Sev | Finding | Fix |
|-----|---------|-----|
| HIGH | `GEMINI_API_KEY`, `SMTP_APP_PASSWORD`, `SMTP_USER` were stored **in plaintext** in the `settings` table of `db/taxkb.db` — an 82 MB file that's trivial to copy/leak, handing over working credentials. | Secrets moved to the gitignored `web/backend/.env` (`chmod 600`); the three secret rows **deleted** from `settings` and the DB **`VACUUM`ed + WAL-truncated** so no plaintext remains in the file (verified by byte-scan of `.db`/`-wal`/`-shm` → 0 hits). Only the non-secret `GEMINI_MODEL` stays in the DB. `config.get_setting` already falls back DB→env, so the app stays **Live**. |
| HIGH | Write paths re-introduced the secret into the DB: `set-gemini-key.sh` wrote `GEMINI_API_KEY` to `settings`; `taxkb config set` would store any key there. | `set-gemini-key.sh` now writes secrets to `backend/.env` (adds `--smtp`); `--model` still updates the DB. `taxkb config set` **refuses** keys ending in `KEY/PASSWORD/SECRET/TOKEN` and points to `.env`. The admin endpoint already refused secrets (only `GEMINI_MODEL` settable). README/`.env.example` updated. |

> ⚠️ **Rotate the exposed credentials** — they sat in plaintext, so treat them as compromised:
> create a **new Gemini key** at <https://aistudio.google.com/apikey> (delete the old one) and a
> **new Gmail app password** (Google Account → Security → App passwords; revoke the old one), then
> `cd web && ./set-gemini-key.sh` and `./set-gemini-key.sh --smtp`. Moving the key ≠ rotating it.

## ✅ Confirmed safe (no action)
Parameterized SQL throughout · no `eval`/`exec`/`subprocess` · no `dangerouslySetInnerHTML`
(renderAnswer builds React nodes, `[Family]` tags are an allowlist) · `secrets.token_urlsafe(32)`
tokens (256-bit) · CORS not wildcard · read-only connection for the read path · logout deletes
the session server-side · company-domain enforced at allowlist time · role read from the DB, not the client.

## ✅ Fixed in this pass
| Sev | Finding | Fix |
|-----|---------|-----|
| CRITICAL | Firecrawl key sat in the project `.env` | Removed; key lives only in `~/.firecrawl.env`; scrapers read it from there; `**/.env` added to `.gitignore`. **You should still rotate the key in the Firecrawl dashboard.** |
| CRITICAL | Sessions never expired | `sessions.expires_at` (24h); `session()` rejects expired; expired rows swept on each login. |
| CRITICAL | No rate limiting (login brute-force / enumeration / Gemini cost) | In-memory limiter: login 5 / 15 min per IP, ask 30 / min per user → `429`. |
| HIGH | `GEMINI_MODEL` interpolated into the API URL | Validated against `[A-Za-z0-9._-]{3,60}`, else default. |
| HIGH | No query length cap (prompt-injection / DoS) | `query` capped at 2000 chars; user query fenced as untrusted data in the Gemini prompt. |
| MEDIUM | WAL not set at connect time | `PRAGMA journal_mode=WAL` + `busy_timeout=3000`. |
| MEDIUM | Scraped URLs rendered as `href` (`javascript:` risk) | `safe_url()` allows only `http(s)`; applied to citations, passages, sources, page endpoints. |
| MEDIUM | No security headers | Middleware adds `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`. |
| MEDIUM | Audit log grew unbounded | 90-day purge on each login. |

## ⏳ Deferred (with rationale)
- **HIGH — tokens in `localStorage` (XSS exfil).** Acceptable on localhost; switch to `httpOnly`
  cookies + CSP before any networked deployment. Partly mitigated now by the 24h expiry + headers.
- **HIGH — login user-enumeration (403 vs 200).** Largely neutralised by rate limiting; the
  upcoming **email 2FA** closes it fully (generic "check your email", real credential = the code).
- **MEDIUM — `require_role` unused.** No admin/dev-only endpoint exists yet; enforce
  `Depends(require_role("admin"))` on every admin-console endpoint from day one (with a test).
- Rate limiting is per-`request.client.host`; behind a proxy use `X-Forwarded-For`.

## 📋 Email-2FA hardening checklist (for the next build)
6-digit code via `secrets.randbelow(1_000_000)` · stored **hashed** (SHA-256) · **10-min expiry** ·
**single-use** (deleted in the session-creating transaction) · **lockout** after 5 wrong attempts ·
`hmac.compare_digest` for comparison · **never logged** · code-send capped 3/hour/email ·
new request invalidates the old code · token issued **only after** the code verifies.
