#!/usr/bin/env bash
# Live source watch: re-seed the watchlist from the KB's own authority-page URLs,
# then fetch + hash-compare up to 80 watched pages (oldest-checked first) and record
# a source_updates row for anything whose content changed — a law-change review signal.
# Safe to run on a schedule (see FEED_SOURCES.md — launchd/cron). No server needed;
# talks straight to the KB.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$HERE/backend"
./.venv/bin/python -c "import app.watch as w; w.ensure_schema(); w.seed_from_kb(); print(w.check_all(80))"
