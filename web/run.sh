#!/usr/bin/env bash
# Launch TaxLens — FastAPI backend (:8077) + Vite frontend (:5173).
# Usage: ./run.sh   then open http://localhost:5173
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# --- backend ---
cd "$HERE/backend"
[ -d .venv ] || python3 -m venv .venv
./.venv/bin/pip install -q -r requirements.txt
set -a; [ -f .env ] && . ./.env; set +a
./.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port 8077 &
BACK=$!

# --- frontend ---
cd "$HERE/frontend"
[ -d node_modules ] || npm install
npm run dev &
FRONT=$!

trap 'kill $BACK $FRONT 2>/dev/null || true' EXIT INT TERM
echo ""
echo "  TaxLens running:  http://localhost:5173   (API: http://localhost:8077)"
echo "  Mode: $([ -n "${GEMINI_API_KEY:-}" ] && echo LIVE || echo mock — add GEMINI_API_KEY to backend/.env for live)"
echo ""
wait
