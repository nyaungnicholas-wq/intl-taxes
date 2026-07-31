#!/usr/bin/env bash
set -euo pipefail
mkdir -p /data
SEED=/app/seed/taxkb.db
LIVE=/data/taxkb.db

reseed() {
  echo "[entrypoint] (re)seeding KB -> $LIVE  (reason: $1)"
  rm -f "$LIVE" "$LIVE-wal" "$LIVE-shm" "$LIVE-journal"
  cp "$SEED" "$LIVE"
}

integrity_ok() {
  python3 - "$LIVE" <<'PY' 2>/dev/null
import sqlite3, sys
try:
    c = sqlite3.connect(sys.argv[1])
    # Full integrity check (not the limited (1) form) so write-path corruption is caught.
    ok = c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    if ok:
        # Prove the DB is actually WRITABLE on this volume — a read-clean but write-corrupt
        # file (the WAL-on-overlayfs failure mode) must still trigger a re-seed.
        c.execute("CREATE TABLE IF NOT EXISTS _boot_probe(x)")
        c.execute("INSERT INTO _boot_probe(x) VALUES(1)")
        c.execute("DELETE FROM _boot_probe")
        c.commit()
    c.close()
    sys.exit(0 if ok else 1)
except Exception:
    sys.exit(1)
PY
}

if [ ! -f "$LIVE" ]; then
  reseed "fresh volume"
elif ! integrity_ok; then
  # A persistent volume can hold a corrupt/half-written DB from an earlier crash. Heal it.
  reseed "existing /data failed integrity check"
elif [ -f /app/seed/KB_VERSION ] && ! cmp -s /app/seed/KB_VERSION /data/KB_VERSION; then
  # The image ships a newer KB than what's on the volume — refresh it.
  reseed "KB version changed"
fi
cp -f /app/seed/KB_VERSION /data/KB_VERSION 2>/dev/null || true
chmod 600 "$LIVE" || true
echo "[entrypoint] KB ready ($(wc -c < "$LIVE") bytes)"

exec uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-8080}" --workers 1
