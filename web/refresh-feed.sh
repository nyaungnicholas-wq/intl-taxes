#!/usr/bin/env bash
# Refresh the TaxLens news feed: pull the newest items from every source, ingest new
# ones, prune anything past the retention window. Safe to run on a schedule (see
# FEED_SOURCES.md — launchd/cron). No server needed; talks straight to the KB.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE/backend"
./.venv/bin/python -c "import app.feed as f; print('feed refresh: +%d new items' % f.refresh())"
