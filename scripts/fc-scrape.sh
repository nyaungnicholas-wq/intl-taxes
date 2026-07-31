#!/usr/bin/env bash
# Scrape a single URL with Firecrawl v2 → sources/<slug>.md (headed, verbatim).
# Usage: scripts/fc-scrape.sh <url> [slug]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# Key lives ONLY in ~/.firecrawl.env (outside the repo). Optional local .env may override.
set -a; [ -f "$HOME/.firecrawl.env" ] && . "$HOME/.firecrawl.env"; [ -f "$HERE/.env" ] && . "$HERE/.env"; set +a
: "${FIRECRAWL_API_KEY:?FIRECRAWL_API_KEY not set — put it in ~/.firecrawl.env}"

URL="${1:?usage: fc-scrape.sh <url> [slug]}"
SLUG="${2:-}"
if [ -z "$SLUG" ]; then
  SLUG=$(printf '%s' "$URL" | sed -E 's#https?://##; s#/+$##; s#[^a-zA-Z0-9]+#-#g; s#^-+##; s#-+$##' | cut -c1-60 | tr '[:upper:]' '[:lower:]')
fi
OUT="$HERE/sources/$SLUG.md"
DATE="$(date +%Y-%m-%d)"

RESP="$(curl -s -X POST https://api.firecrawl.dev/v2/scrape \
  -H "Authorization: Bearer $FIRECRAWL_API_KEY" \
  -H "Content-Type: application/json" \
  -d "$(jq -n --arg u "$URL" '{url:$u, formats:["markdown"], onlyMainContent:true}')")"

if [ "$(printf '%s' "$RESP" | jq -r '.success // false')" != "true" ]; then
  echo "FAILED [$SLUG]: $(printf '%s' "$RESP" | jq -r '.error // .')" >&2
  exit 1
fi

TITLE="$(printf '%s' "$RESP" | jq -r '.data.metadata.title // ""')"
CREDITS="$(printf '%s' "$RESP" | jq -r '.data.metadata.creditsUsed // "?"')"

{
  printf -- '---\nslug: %s\nurl: %s\ntitle: %s\nmethod: firecrawl\nfetched: %s\n---\n\n' \
    "$SLUG" "$URL" "$TITLE" "$DATE"
  printf '# %s\n\n> Source: %s · fetched %s · via Firecrawl\n\n---\n\n' "$TITLE" "$URL" "$DATE"
  printf '%s' "$RESP" | jq -r '.data.markdown'
} > "$OUT"

echo "saved → sources/$SLUG.md  (credits: $CREDITS, $(wc -l < "$OUT" | tr -d ' ') lines)"
