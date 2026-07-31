# TaxLens — Pre-Deploy Hardening Checklist

TaxLens ships **local-first** (loopback bind, CORS pinned to `localhost`, DB `chmod 600`,
Live/mock via a per-user or local key). Everything below must be true **before** the API is
reachable from anywhere other than the local machine. Nothing here is optional for a
networked deployment — the defaults are safe for `localhost` and unsafe on the open internet.

---

## 1. Cookies — force `Secure` behind HTTPS
The session cookie is `httpOnly` + `SameSite=Lax`, but ships `Secure=False` so local `http://`
dev works. On any HTTPS deployment the cookie **must** be marked `Secure` so it is never sent
over plaintext.

- [ ] Serve **only over HTTPS** (TLS terminated at the proxy/load balancer).
- [ ] Set **`TAXLENS_COOKIE_SECURE=1`** in the backend environment.
- [ ] Confirm the `Set-Cookie` on `/api/auth/verify` carries `Secure` (DevTools → Network).

## 2. CORS — pin to the production domain (never wildcard)
Origins come from **`TAXLENS_CORS_ORIGINS`** (comma-separated); unset → the `localhost` dev
defaults. The API sends the credentialed session cookie, so a `*` origin is both refused by
browsers and a CSRF-grade mistake — set the exact origin(s).

- [ ] Set **`TAXLENS_CORS_ORIGINS="https://taxlens.yourdomain.com"`** (add staging origins comma-separated if needed).
- [ ] Do **not** use `*`. Do not add `http://` origins in production.
- [ ] Verify a request from a random origin is rejected (no `Access-Control-Allow-Origin` echo).

## 3. Dev-auth OTP bypass — keep it OFF
`TAXLENS_DEV_AUTH=1` lets `/api/auth/request-code` return the 2FA code in the JSON body when no
SMTP is configured (local-dev convenience only). It is a **full 2FA bypass** if ever active off-box.

`dev_auth_enabled()` now requires **BOTH** `TAXLENS_DEV_AUTH` truthy **AND** the app being
*effectively local* (`TAXLENS_LOCAL=1`, or a loopback `TAXLENS_HOST`/`HOST`/`UVICORN_HOST`).
A stray `TAXLENS_DEV_AUTH` alone can no longer flip the bypass on. Still, in production:

- [ ] **`TAXLENS_DEV_AUTH` is unset** (not just falsy) in the deployment environment.
- [ ] **`TAXLENS_LOCAL` is unset** and the host binding is **not** loopback.
- [ ] Real email 2FA is configured (see §4) so the OTP is delivered, never surfaced in a response.

## 4. Email 2FA (SMTP) — configure real delivery
With SMTP configured, the OTP is emailed and **never** returned in an API response (a failed
send returns `503`, not the code). Without it, and off-box, sign-in has no delivery channel.

- [ ] Set **`SMTP_USER`** and **`SMTP_APP_PASSWORD`** (Gmail app password; quote if it has spaces).
- [ ] Optionally set `SMTP_FROM`.
- [ ] Send a real test code end-to-end and confirm no `dev_code`/`dev_mode` in the response body.

## 5. Session-token secret — 32+ bytes
- [ ] Set **`TAXLENS_KEY_SECRET`** to a fresh **≥32-byte** random value
      (e.g. `python3 -c "import secrets; print(secrets.token_urlsafe(48))"`).
- [ ] Store it in the secret manager / env — **never** in the repo, DB, or a committed `.env`.
- [ ] Rotating it invalidates existing sessions (expected — users re-authenticate).

## 6. Rotate all credentials that ever touched a `.env` / the DB
Treat anything that sat in a flat file or the DB as compromised — move ≠ rotate.

- [ ] **Gemini API key** — issue a new one at <https://aistudio.google.com/apikey>, delete the old.
- [ ] **Gmail app password** — revoke the old, generate a new one (Google Account → Security → App passwords).
- [ ] **Firecrawl key** (if used by scrapers) — rotate in the Firecrawl dashboard.
- [ ] Confirm the private `.env` is `chmod 600` and gitignored; no secret rows remain in `settings`.

## 7. Durable spend caps + shared rate-limit store
The in-process rate limiter is per-worker and resets on restart — it does **not** cap real spend
across a multi-worker / multi-host deployment, and a BYOK/live key can run up cost.

- [ ] Move rate limiting to a **shared store** (e.g. Redis) so limits hold across workers/hosts.
- [ ] Set **hard spend caps / budget alerts** on the LLM provider (Gemini and any BYOK providers).
- [ ] Behind a proxy, derive the client IP from a trusted **`X-Forwarded-For`** (don't trust it raw).

## 8. Database — hosted, backed up, private
- [ ] Host the DB on managed/persistent storage (not an ephemeral container FS).
- [ ] Enforce file perms / access controls (equivalent of the local `chmod 600`).
- [ ] **Automated backups** with a tested restore path; encrypt backups at rest.
- [ ] Keep the DB off the public network; app-only access.

---

## Fast pre-flight (env summary)
```
TAXLENS_COOKIE_SECURE=1
TAXLENS_CORS_ORIGINS=https://taxlens.yourdomain.com
TAXLENS_KEY_SECRET=<≥32-byte random>
SMTP_USER=...           SMTP_APP_PASSWORD=...
# and NOT set in production:
#   TAXLENS_DEV_AUTH   TAXLENS_LOCAL
```
Serve over HTTPS · shared rate-limit store + provider spend caps · hosted DB + backups ·
rotate Gemini / Gmail / Firecrawl credentials.
