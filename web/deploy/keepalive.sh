#!/usr/bin/env bash
# Keep the free Hugging Face Space warm. Free Spaces sleep when idle, which costs
# visitors a 20-40s cold start; a lightweight /api/health ping every 10 minutes
# keeps the container resident (and the in-app feed refresh loop running).
# Installed as launchd agent com.taxlens.keepalive (StartInterval 600).
URL="https://n1ch0las-taxlens.hf.space/api/health"
LOG="/tmp/taxlens-keepalive.log"
code=$(curl -s -m 55 -o /dev/null -w "%{http_code} %{time_total}s" "$URL" 2>>"$LOG")
echo "$(date '+%F %T') $code" >> "$LOG"
# Keep the log from growing unbounded (~10 KB retained).
tail -c 10240 "$LOG" > "$LOG.tmp" 2>/dev/null && mv "$LOG.tmp" "$LOG"
