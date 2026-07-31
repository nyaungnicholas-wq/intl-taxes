# TaxLens — ONE production image. BUILD CONTEXT = the intl-taxes ROOT (so both web/ and db/
# are reachable). From the repo root run:  fly deploy -c web/deploy/fly.toml   (see SHIP_TOMORROW.md)

# ---- stage 1: build the React frontend ----
FROM node:20-slim AS web
WORKDIR /web
COPY web/frontend/package.json web/frontend/package-lock.json ./
RUN npm ci
COPY web/frontend/ .
RUN npm run build      # -> /web/dist

# ---- stage 2: python runtime ----
FROM python:3.12-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY web/backend/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY web/backend/app ./app
COPY web/backend/tests ./tests
COPY web/backend/eval ./eval
# country catalog (territories.csv → full ~147-country resolver) + reference CSVs
COPY data ./data
# glossary terms for /api/glossary hover-to-define (parsed by app/glossary.py)
COPY GLOSSARY.md ./GLOSSARY.md
COPY --from=web /web/dist ./frontend/dist

# Seed KB baked into the image (read side); volume holds the live/writable copy.
COPY db/taxkb.db /app/seed/taxkb.db
# SANITIZE the seed: strip ALL per-user / runtime data so a shipped image never carries the
# builder's emails, sessions, encrypted BYOK keys, profile, chat history, or audit log. Only
# the public tax KNOWLEDGE remains. FAILS THE BUILD if any user/email data survives.
RUN python - <<'PY'
import sqlite3, sys
c = sqlite3.connect('/app/seed/taxkb.db')
for t in ('users','sessions','pending_codes','user_api_keys','user_llm_pref','user_profile',
          'user_memory','conversations','messages','audit_log','source_updates','source_watch'):
    try: c.execute(f'DELETE FROM {t}')
    except Exception: pass
c.commit(); c.execute('VACUUM')
# Assert no user/email/secret data survived (build-fail gate against future per-user tables).
bad = 0
for (t,) in c.execute("SELECT name FROM sqlite_master WHERE type='table'"):
    cols = [r[1].lower() for r in c.execute(f'PRAGMA table_info("{t}")')]
    if any(k in col for col in cols for k in ('email','token','enc_key','password','session')):
        n = c.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0]
        if n: print(f'LEAK: {t} still has {n} rows'); bad += n
c.close()
if bad: sys.exit('SEED SANITIZE FAILED — user data would ship')
print('seed sanitized — no user/runtime data in the image')
PY

# Stamp the KB version (content hash of the sanitized seed) so the entrypoint can detect a
# refreshed seed on a persistent volume and re-seed /data instead of serving a stale/corrupt copy.
RUN sha256sum /app/seed/taxkb.db | cut -c1-32 > /app/seed/KB_VERSION && cat /app/seed/KB_VERSION

COPY web/deploy/docker-entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

ENV TAXKB_DB=/data/taxkb.db \
    TAXLENS_FRONTEND_DIST=/app/frontend/dist \
    TAXLENS_COOKIE_SECURE=1 \
    TAXLENS_PROD=1 \
    PORT=8080 \
    PYTHONUNBUFFERED=1
EXPOSE 8080
ENTRYPOINT ["/app/entrypoint.sh"]
