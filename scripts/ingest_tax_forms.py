#!/usr/bin/env python3
"""Ingest curated international-tax forms & rules into the KB.

Loads data/tax-forms.csv into the `tax_forms` table. Idempotent: deletes the
prior 'taxlens-reference' rows before re-loading, so re-runs don't duplicate.

Usage:
  python3 scripts/ingest_tax_forms.py

DB path: $TAXKB_DB, else db/taxkb.db (relative to the repo root, like build_db.py).
"""
import os
import csv
import sys
import time
import sqlite3
from collections import Counter
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.environ.get("TAXKB_DB") or os.path.join(ROOT, "db", "taxkb.db")
CSV_PATH = os.path.join(ROOT, "data", "tax-forms.csv")
SOURCE_SLUG = "taxlens-reference"

CREATE_SQL = """
CREATE TABLE IF NOT EXISTS tax_forms(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  iso TEXT, jurisdiction TEXT, kind TEXT, code TEXT, name TEXT, category TEXT,
  purpose TEXT, applies_to TEXT, deadline TEXT, thresholds TEXT,
  authority TEXT, official_url TEXT, fact_keys TEXT, notes TEXT,
  source_slug TEXT, fetched TEXT
);
"""

INSERT_COLS = ("iso", "jurisdiction", "kind", "code", "name", "category", "purpose",
               "applies_to", "deadline", "thresholds", "authority", "official_url",
               "fact_keys", "notes", "source_slug", "fetched")
INSERT_SQL = ("INSERT INTO tax_forms(" + ",".join(INSERT_COLS) + ") VALUES("
              + ",".join("?" * len(INSERT_COLS)) + ")")


def conn():
    os.makedirs(os.path.dirname(DB), exist_ok=True)
    c = sqlite3.connect(DB)
    c.execute("PRAGMA journal_mode=WAL")      # concurrent readers safe
    c.execute("PRAGMA busy_timeout=5000")
    return c


def _norm_iso(v):
    """ISO-2 uppercase; blank stays blank for multilateral rows."""
    v = (v or "").strip().upper()
    return v


def load_rows():
    if not os.path.exists(CSV_PATH):
        print(f"! missing CSV: {CSV_PATH}", file=sys.stderr)
        sys.exit(1)
    today = date.today().isoformat()
    rows = []
    with open(CSV_PATH, encoding="utf-8") as f:
        for r in csv.DictReader(f):
            rows.append((
                _norm_iso(r.get("iso")),
                (r.get("jurisdiction") or "").strip(),
                (r.get("kind") or "").strip().lower(),
                (r.get("code") or "").strip(),
                (r.get("name") or "").strip(),
                (r.get("category") or "").strip().lower(),
                (r.get("purpose") or "").strip(),
                (r.get("applies_to") or "").strip(),
                (r.get("deadline") or "").strip(),
                (r.get("thresholds") or "").strip(),
                (r.get("authority") or "").strip(),
                (r.get("official_url") or "").strip(),
                (r.get("fact_keys") or "").strip(),
                (r.get("notes") or "").strip(),
                SOURCE_SLUG,
                today,
            ))
    return rows


def ingest(c, rows):
    c.execute(CREATE_SQL)
    c.execute("DELETE FROM tax_forms WHERE source_slug=?", (SOURCE_SLUG,))
    c.executemany(INSERT_SQL, rows)
    c.commit()


def main():
    rows = load_rows()
    last_err = None
    for attempt in range(2):   # one retry on a transient lock
        try:
            c = conn()
            ingest(c, rows)
            break
        except sqlite3.OperationalError as e:
            last_err = e
            if "database is locked" in str(e).lower() and attempt == 0:
                time.sleep(1.0)
                continue
            raise
    else:
        raise last_err

    # Per-jurisdiction summary.
    by_iso = Counter(r[0] or "(multilateral)" for r in rows)
    total = c.execute("SELECT COUNT(*) FROM tax_forms WHERE source_slug=?",
                      (SOURCE_SLUG,)).fetchone()[0]
    print("DB:", DB)
    print("Loaded tax_forms (source_slug=%s):" % SOURCE_SLUG)
    for iso in sorted(by_iso):
        print(f"  {iso:16} {by_iso[iso]}")
    print(f"  {'TOTAL':16} {total}")
    c.close()


if __name__ == "__main__":
    main()
