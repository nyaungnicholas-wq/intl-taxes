# Ship TaxLens tomorrow — your runbook

Everything on the code side is done. This is **your ~45–60 min of account work**. All the
credential steps I *can't* do (they're your Google/NVIDIA/domain accounts).

Recommended host: **Fly.io** — free allowance, a **persistent volume** (so company logins & data
survive restarts), one custom domain, auto-HTTPS. One image serves the whole app.

---

## 0. Rotate the 3 secrets first (5 min — you said you'd do all)
- **NVIDIA key:** build.nvidia.com → new `nvapi-…` key (revoke the old one).
- **Gmail app password:** Google Account → Security → App passwords → make a new one *for TaxLens login codes*; revoke the old leaked one.
- **Server secret:** run `openssl rand -base64 32` → that's your `TAXLENS_KEY_SECRET`.

## 1. Buy a domain (5 min)
Any registrar (Namecheap/Cloudflare, ~$12). e.g. `taxlens.app` or `taxlens-yourname.com`.
You'll point it at Fly in step 4.

## 2. Install Fly + launch (10 min)
> ⚠️ Run from the **intl-taxes ROOT** (not `web/`). The build needs both `web/` and `db/`.
> ⚠️ Use ONLY this Fly path. Do NOT use `DEPLOY.md` Option A (it rsyncs your *unsanitized*
> live DB) and NEVER copy `web/backend/.env` to a server (it holds the dev-auth flags + key).
> The image auto-**sanitizes** the seed DB (strips your emails/sessions/keys/history).
```bash
brew install flyctl        # or: curl -L https://fly.io/install.sh | sh
fly auth signup            # free; needs a card for identity, free allowance applies
cd "~/claude code/intl-taxes"     # <-- REPO ROOT
fly launch --no-deploy --copy-config --config web/deploy/fly.toml --dockerfile web/deploy/Dockerfile.allinone
# when asked: edit `app` in web/deploy/fly.toml if the name is taken; pick a nearby region;
# YES create the volume `taxlens_data` (1GB).
```

## 3. Set the secrets, then deploy (10 min)
```bash
fly secrets set \
  NVIDIA_API_KEY="nvapi-YOUR_NEW_KEY" \
  NVIDIA_MODEL="meta/llama-3.1-70b-instruct" \
  TAXLENS_KEY_SECRET="PASTE_openssl_rand_base64_32" \
  SMTP_USER="you@gmail.com" \
  SMTP_APP_PASSWORD="YOUR_NEW_GMAIL_APP_PASSWORD" \
  TAXLENS_CORS_ORIGINS="https://taxlens.yourdomain.com"
fly deploy
```
> **Do NOT set** `TAXLENS_DEV_AUTH` or `TAXLENS_LOCAL` — those are localhost-only and must
> never exist in production (login would leak codes). The image doesn't ship them.

## 4. Point your domain (5 min)
```bash
fly certs add taxlens.yourdomain.com
```
Fly prints an A/AAAA (or CNAME) record — add it at your registrar's DNS. Cert issues in a
few minutes. Your live URL: **https://taxlens.yourdomain.com**

## 5. Add your company users + smoke test (5 min)
```bash
fly ssh console -C "python -m app 2>/dev/null; true"   # (optional shell)
# add teammates (company-domain emails only; you're already the owner):
fly ssh console -C "/app/.venv/bin/python - <<'PY'
import app.auth as a
a.add_user('colleague@example.com','dev')
print('added')
PY"
```
Then in a browser:
1. Open your URL → enter your email → **Send code** → check your inbox → enter code → in.
2. Ask "corporate tax rate in Germany" → expect a cited answer.
3. Check the **Feed**, **Browse** (117 rate countries), **Sources → Live updates** panel.

## 6. Turn on the two schedulers (optional, keeps it fresh hands-off)
Fly cron (or a GitHub Action) hitting the admin endpoints, or run inside the machine:
- News feed: `web/refresh-feed.sh` (every 3h)
- Law-change watch: `web/watch-sources.sh` (every 6h)
See `web/FEED_SOURCES.md` for the launchd/cron snippets.

---

## Even-simpler fallback (no card, but data resets on redeploy): Render
Push the repo to GitHub → Render → New Web Service → Docker → `web/deploy/Dockerfile.allinone`
→ set the same env vars. **Free tier has no persistent disk**, so added users/sessions reset
on each restart — fine for a demo, not for standing users. Add a $7 disk (mount `/data`) to
make it durable, then it matches the Fly setup.

## Honest status at ship
- ✅ Grounded answers, 147 countries (fresh 2026-07-04), 49 primary treaty corridors, live
  news + law-change watch, invite-only 2FA login, encrypted keys, rate-limited, eval 72/72.
- ⚠️ Deep coverage is strongest for the original 8 majors; the other ~139 are broad but
  lighter. Tell pilot users to treat non-major countries as "starting point, verify."
- ⚠️ SQLite + 1 machine is right for a pilot; move to Postgres/Redis before heavy concurrent load.
