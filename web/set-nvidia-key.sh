#!/usr/bin/env bash
# Store the NVIDIA NIM API key in the gitignored backend/.env (chmod 600).
# The whole app (all users without a personal BYOK key) then uses this key.
#
# Usage:
#   ./set-nvidia-key.sh                 # prompt for the NVIDIA key (hidden) -> backend/.env
#   ./set-nvidia-key.sh --model <id>    # set NVIDIA_MODEL (non-secret) -> backend/.env
#
# The key is read interactively only — never as an argv argument, which would leak it
# into shell history and the process list (`ps aux`).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ENV_FILE="$HERE/backend/.env"

upsert() {  # upsert KEY VALUE into ENV_FILE
  local k="$1" v="$2"
  touch "$ENV_FILE"; chmod 600 "$ENV_FILE"
  if grep -qE "^${k}=" "$ENV_FILE" 2>/dev/null; then
    # replace the existing line (portable in-place edit)
    grep -vE "^${k}=" "$ENV_FILE" > "$ENV_FILE.tmp" && mv "$ENV_FILE.tmp" "$ENV_FILE"
  fi
  printf '%s=%s\n' "$k" "$v" >> "$ENV_FILE"
  chmod 600 "$ENV_FILE"
}

if [ "${1:-}" = "--model" ]; then
  MODEL="${2:?usage: ./set-nvidia-key.sh --model <model-id>}"
  upsert "NVIDIA_MODEL" "$MODEL"
  echo "✓ NVIDIA_MODEL set to $MODEL (backend/.env). Restart the API to apply."
  exit 0
fi

printf 'Paste your NVIDIA NIM API key (nvapi-…), then press Enter.\nInput is hidden: '
read -rs KEY
echo
KEY="$(printf '%s' "$KEY" | tr -d '[:space:]')"
if [ -z "$KEY" ]; then echo "No key entered — nothing changed."; exit 1; fi
case "$KEY" in
  nvapi-*) : ;;
  *) echo "⚠  That doesn't start with 'nvapi-' — saving it anyway, but double-check it." ;;
esac

upsert "NVIDIA_API_KEY" "$KEY"
echo "✓ NVIDIA key saved to backend/.env (chmod 600). Tell Claude 'done' — it will restart the API and verify."
