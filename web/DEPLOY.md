# Deploying TaxLens — from laptop to a real HTTPS URL

Everything is packaged in `deploy/`. Two good paths; **Option A is recommended** (one
server, one command, automatic HTTPS, ~$6–12/mo).

---

## Option A — one VPS with Docker Compose (recommended)

**You need:** a VPS (Hetzner CX22 / DigitalOcean basic droplet / Lightsail), a domain,
and 30–45 minutes.

1. **Create the server** (Ubuntu 24.04, 2GB+ RAM). Install Docker:
   `curl -fsSL https://get.docker.com | sh`
2. **DNS:** add an A record → `taxlens.yourdomain.com` → the server's IP.
3. **Copy the app up** (from your Mac):
   ```bash
   rsync -av --exclude node_modules --exclude .venv --exclude db/staging \
     "~/claude code/intl-taxes/web" "~/claude code/intl-taxes/db/taxkb.db" \
     root@SERVER_IP:/opt/taxlens/
   ```
4. **On the server:**
   ```bash
   cd /opt/taxlens/web/deploy
   mkdir -p data && mv /opt/taxlens/taxkb.db data/taxkb.db && chmod 600 data/taxkb.db
   cp .env.production.example .env && nano .env     # fill EVERY value
   chmod 600 .env
   docker compose up -d --build
   ```
5. **Done.** `https://taxlens.yourdomain.com` is live with auto-renewing TLS.
   - Add your team: `docker compose exec api python -m app --help` or manage users
     via the Admin tab (allowlist emails, roles).
   - Logs: `docker compose logs -f api` · Update: `git pull && docker compose up -d --build`

## Option B — managed PaaS (no server admin)

- **Backend** → Render.com / Fly.io (Dockerfile: `deploy/Dockerfile.backend`;
  mount a 1GB persistent volume at `/data`; upload `taxkb.db` there; set the same
  env vars as `.env.production.example`).
- **Frontend** → Vercel/Netlify (`cd frontend && npm run build`, publish `dist/`),
  set a rewrite of `/api/*` → your backend URL.
- More moving parts than Option A; use it only if you can't run a VPS.

---

## Pre-launch checklist (do ALL of these — see also HARDENING.md)

- [ ] **Rotate the two compromised credentials** (old Gemini key + Gmail app password)
      — delete at aistudio.google.com/apikey and Google Account → App passwords.
      Put only the NEW app password in `deploy/.env`.
- [ ] `TAXLENS_KEY_SECRET` set to fresh `openssl rand -base64 32` output.
- [ ] `TAXLENS_COOKIE_SECURE=1` (compose sets it), real `DOMAIN`, real `TAXLENS_CORS_ORIGINS`.
- [ ] `TAXLENS_DEV_AUTH` / `TAXLENS_LOCAL` **absent** in production.
- [ ] SMTP works: request a login code, confirm the email arrives (2FA is the front door).
- [ ] **Backups:** nightly copy of `deploy/data/` (taxkb.db + .key_secret) off-box:
      `crontab: 0 3 * * * tar czf /backup/taxlens-$(date +\%F).tgz /opt/taxlens/web/deploy/data`
- [ ] **Spend sanity:** the NVIDIA key is free-tier; per-user rate limits are in-app.
      Watch usage at build.nvidia.com the first week.
- [ ] Smoke test after deploy: login → Ask "Ireland corporate tax rate" (expect 12.5%,
      cited) → upload a screenshot in the assistant → check the Feed digest.

## Scaling notes (later, when real users arrive)

- SQLite + 1 worker is fine for a small team pilot. Before >1 worker or >~20
  concurrent users: move rate-limit/session state to Redis and consider Postgres
  (or litestream replication for the SQLite file).
- The eval harness (`backend/eval/run_eval.py`) is your regression gate — run it
  before every deploy: it must stay 30/30.
