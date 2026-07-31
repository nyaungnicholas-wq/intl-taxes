#!/usr/bin/env bash
# Store TaxLens SECRETS in the gitignored backend .env (chmod 600) — NOT in the DB.
# Secrets-at-rest were moved out of db/taxkb.db on 2026-06-30; the DB no longer holds
# any secret. config.get_setting() reads the DB first, then falls back to these env vars.
#
# Usage:
#   ./set-gemini-key.sh                 # prompt for the Gemini API key (hidden) -> backend/.env
#   ./set-gemini-key.sh --smtp          # prompt for the Gmail SMTP app password (hidden) -> backend/.env
#   ./set-gemini-key.sh --model <id>    # set GEMINI_MODEL (NON-secret) in the DB
#
# Secrets are read interactively only — never as an argv argument, which would leak
# them into shell history and the process list (`ps aux`).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HERE/backend/.env"
DB="${TAXKB_DB:-$HERE/../db/taxkb.db}"

# --- model: non-secret, lives in the DB (the admin console manages it there too) ---
if [ "${1:-}" = "--model" ]; then
  MODEL="${2:?usage: ./set-gemini-key.sh --model <model-id>}"
  [ -f "$DB" ] || { echo "DB not found at $DB"; exit 1; }
  python3 - "$DB" "$MODEL" <<'PY'
import sys, sqlite3
db, v = sys.argv[1], sys.argv[2]
con = sqlite3.connect(db); con.execute("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT)")
con.execute("INSERT INTO settings(key,value) VALUES('GEMINI_MODEL',?) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (v,))
con.commit(); con.close()
PY
  echo "✓ model set to $MODEL (in db/taxkb.db). Takes effect on the next question."
  exit 0
fi

# --- secrets: live ONLY in backend/.env ---
if [ "${1:-}" = "--smtp" ]; then
  VAR="SMTP_APP_PASSWORD"; LABEL="Gmail SMTP app password"
else
  VAR="GEMINI_API_KEY";    LABEL="Gemini API key"
fi

read -rsp "Paste your $LABEL: " VAL; echo
[ -z "$VAL" ] && { echo "Nothing entered. No change."; exit 1; }

[ -f "$ENV_FILE" ] || { touch "$ENV_FILE"; chmod 600 "$ENV_FILE"; }

# Pass the secret via the environment, NOT argv (argv is visible in `ps`). The helper
# sets/replaces the KEY="value" line in .env, double-quoted so `set -a; . ./.env` sources
# it cleanly even when the value contains spaces (Gmail app passwords do).
SECRET_VAL="$VAL" python3 - "$ENV_FILE" "$VAR" <<'PY'
import os, sys
path, var = sys.argv[1], sys.argv[2]
val = os.environ["SECRET_VAL"]
q = '"' + val.replace('\\', '\\\\').replace('"', '\\"').replace('$', '\\$').replace('`', '\\`') + '"'
try:
    lines = open(path).read().splitlines()
except FileNotFoundError:
    lines = []
out, found = [], False
for ln in lines:
    if ln.lstrip().startswith(var + "="):
        out.append(f"{var}={q}"); found = True
    else:
        out.append(ln)
if not found:
    out.append(f"{var}={q}")
open(path, "w").write("\n".join(out) + "\n")
os.chmod(path, 0o600)
PY

echo "✓ $LABEL stored in backend/.env (chmod 600, gitignored — NOT in the DB)."
echo "  The key is loaded at startup, so restart the backend to pick it up:"
echo "    kill the uvicorn on :8077 (it auto-respawns reading .env), or re-run ./run.sh."
echo "  The header pill flips to 'Live' once it's back up."
