"""Primary tax-law authority data — the genuine 'Verified' tier.

Unlike the rest of the KB (commercial summaries + statistics), this holds facts
from a PRIMARY authority: the publication of the government body that administers
the tax. Today that is IRS Table 1 — "Tax Rates on Income Other Than Personal
Service Income Under ... Income Tax Treaties" (Rev. May 2023) — the U.S. tax
authority's own published treaty withholding rates (U.S. as the source country),
carrying the treaty ARTICLE citation and the ownership conditions.

A fact backed by a PRIMARY family ('IRS', tier=primary in families.py) earns a true
"Verified" badge — distinct from "Corroborated" (>=2 agreeing secondary summaries).
Provenance is kept verbatim (the `snippet` column is the exact source row) so every
figure is auditable against the official PDF at `official_url`.
"""
import sqlite3
from .db import db_path

TABLE = "irs_treaty_wht"


def ensure_schema():
    """Idempotent — create the primary-treaty table if absent (startup self-heal)."""
    con = sqlite3.connect(db_path())
    try:
        con.execute(f"""
            CREATE TABLE IF NOT EXISTS {TABLE} (
                payer_iso     TEXT NOT NULL,
                partner_iso   TEXT NOT NULL,
                partner_name  TEXT,
                income_type   TEXT NOT NULL,   -- 'dividends' | 'interest' | 'royalties'
                rate          TEXT NOT NULL,    -- headline treaty rate, e.g. '0', '15'
                condition     TEXT,             -- reduced-rate / ownership conditions
                article       TEXT,             -- treaty article citation, e.g. '12(1)'
                authority     TEXT,             -- 'IRS'
                source_slug   TEXT,             -- 'irs-treaty-tables'
                official_url  TEXT,
                snippet       TEXT,             -- VERBATIM source row (provenance)
                rev           TEXT,             -- source revision, e.g. '2023-05'
                fetched       TEXT,
                PRIMARY KEY (payer_iso, partner_iso, income_type)
            )""")
        con.commit()
    finally:
        con.close()


def lookup_treaty(con, payer_iso, partner_iso, income_type):
    """Return the PRIMARY treaty-WHT record for payer->partner of this income type,
    or None. Read-only; never raises (missing table -> None)."""
    try:
        r = con.execute(
            f"SELECT rate, condition, article, authority, source_slug, official_url, snippet, rev "
            f"FROM {TABLE} WHERE payer_iso=? AND partner_iso=? AND income_type=?",
            ((payer_iso or "").upper(), (partner_iso or "").upper(), (income_type or "").lower()),
        ).fetchone()
    except Exception:
        return None
    return dict(r) if r else None


def has_any(con, payer_iso, partner_iso):
    """True if any PRIMARY treaty record exists for this corridor (any income type)."""
    try:
        r = con.execute(
            f"SELECT 1 FROM {TABLE} WHERE payer_iso=? AND partner_iso=? LIMIT 1",
            ((payer_iso or "").upper(), (partner_iso or "").upper()),
        ).fetchone()
    except Exception:
        return False
    return bool(r)
