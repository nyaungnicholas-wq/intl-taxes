#!/usr/bin/env python3
"""Ingest the OECD Corporate Tax Statistics "Treaty based withholding tax rates"
dataset (data-explorer.oecd.org, SDMX dataflow OECD.CTP.TPS/DSD_WHT@DF_WHT_TREATY)
into db/taxkb.db as the `oecd_treaty_wht` table.

Why: non-US treaty corridors rest on PwC alone (single_source). OECD is an
independent statistical family — where its rate AGREES with PwC, the pairwise
treaty claims in web/backend/app/corroborate.py flip to "verified (2 families)"
with no corroboration-engine changes (see SOURCES.md, 2026-07-16 research).

Semantics note (validated 2026-07-16 against IRS Table 1 + PwC): OECD reports the
treaty rate for SUBSTANTIAL-HOLDING dividends (participation rate), while PwC/IRS
tables lead with the portfolio rate — so dividends agree only ~66% of the time
(interest 87%, royalties 78%). The corroboration wiring only counts OECD when the
values agree, so the mismatch is honest by construction, never an overclaim.

Usage (any python3, stdlib only):
    python3 scripts/ingest_oecd_treaty_wht.py [--csv /path/to/cached.csv]

Backs nothing up itself — take a taxkb.db.bak-runNN copy first.
"""
import argparse
import csv
import io
import os
import sqlite3
import sys
import urllib.request
from datetime import date

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "db", "taxkb.db")
TERRITORIES = os.path.join(ROOT, "data", "territories.csv")

SDMX_URL = ("https://sdmx.oecd.org/public/rest/data/"
            "OECD.CTP.TPS,DSD_WHT@DF_WHT_TREATY,1.0/all?format=csvfilewithlabels")
EXPLORER_URL = ("https://data-explorer.oecd.org/vis?df[ds]=DisseminateFinalDMZ"
                "&df[id]=DSD_WHT%40DF_WHT_TREATY&df[ag]=OECD.CTP.TPS")

MEASURES = {"WHT_DIV": "dividends", "WHT_INT": "interest",
            "WHT_ROY": "royalties", "WHT_TEC": "technical_fees"}

# ISO3 -> ISO2 beyond territories.csv (the db.py hardcoded resolver set).
EXTRA_ISO = {"USA": "US", "GBR": "GB", "DEU": "DE", "FRA": "FR", "IRL": "IE",
             "NLD": "NL", "SGP": "SG", "ARE": "AE", "CHE": "CH", "LUX": "LU",
             "BEL": "BE", "ESP": "ES", "ITA": "IT", "PRT": "PT", "AUT": "AT",
             "SWE": "SE", "DNK": "DK", "FIN": "FI", "NOR": "NO", "POL": "PL",
             "GRC": "GR", "CAN": "CA", "MEX": "MX", "BRA": "BR", "ARG": "AR",
             "AUS": "AU", "NZL": "NZ", "JPN": "JP", "CHN": "CN", "HKG": "HK",
             "IND": "IN", "KOR": "KR", "IDN": "ID", "MYS": "MY", "THA": "TH",
             "VNM": "VN", "PHL": "PH", "SAU": "SA", "QAT": "QA", "ISR": "IL",
             "TUR": "TR", "ZAF": "ZA", "NGA": "NG", "EGY": "EG", "CYP": "CY",
             "MLT": "MT", "EST": "EE", "HUN": "HU", "CZE": "CZ", "ROU": "RO",
             "BMU": "BM", "CYM": "KY"}


def iso_map():
    m = dict(EXTRA_ISO)
    with open(TERRITORIES, newline="") as f:
        for r in csv.DictReader(f):
            m.setdefault(r["iso3"], r["iso2"])
    return m


def load_rows(csv_path=None):
    if csv_path:
        with open(csv_path, newline="") as f:
            return list(csv.DictReader(f))
    print(f"fetching {SDMX_URL} ...")
    with urllib.request.urlopen(SDMX_URL, timeout=300) as r:
        return list(csv.DictReader(io.TextIOWrapper(r, encoding="utf-8")))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--csv", help="cached CSV (skips the SDMX fetch)")
    args = ap.parse_args()

    rows = load_rows(args.csv)
    iso = iso_map()
    today = date.today().isoformat()

    con = sqlite3.connect(DB)
    con.execute("PRAGMA journal_mode=DELETE")   # self-contained file (HF seed rule: never WAL)
    con.execute("""CREATE TABLE IF NOT EXISTS oecd_treaty_wht(
        payer_iso    TEXT NOT NULL,
        partner_iso  TEXT NOT NULL,
        income_type  TEXT NOT NULL,   -- dividends | interest | royalties | technical_fees
        rate         REAL NOT NULL,   -- OBS_VALUE (percent)
        year         INTEGER NOT NULL,
        treaty_date  TEXT,            -- TREATY_DATE dimension (signature year)
        source_slug  TEXT NOT NULL DEFAULT 'oecd',
        dataset      TEXT,
        official_url TEXT,
        fetched      TEXT,
        PRIMARY KEY (payer_iso, partner_iso, income_type, year))""")
    con.execute("CREATE INDEX IF NOT EXISTS idx_oecd_treaty_pair "
                "ON oecd_treaty_wht(payer_iso, partner_iso)")

    # A few corridors carry TWO treaty vintages for the same (pair, type, year) — an
    # old convention plus a renegotiated one (e.g. FI→FR 1972 vs 1982) — sometimes with
    # different rates. Group first and deterministically keep the NEWEST treaty date
    # ('_Z' / missing ranks lowest), instead of letting CSV row order pick the winner.
    def _tdate_rank(td):
        td = (td or "").strip()
        return int(td[:4]) if td[:4].isdigit() else -1

    best = {}
    skip_area = skip_val = 0
    unmapped = set()
    for r in rows:
        typ = MEASURES.get(r["MEASURE"])
        if not typ or r.get("LEGAL_BASIS") != "TRE":
            continue
        payer, partner = iso.get(r["REF_AREA"]), iso.get(r["COUNTERPART_AREA"])
        if not payer or not partner:
            unmapped.add(r["REF_AREA"] if r["REF_AREA"] not in iso else r["COUNTERPART_AREA"])
            skip_area += 1
            continue
        try:
            rate = float(r["OBS_VALUE"])
            year = int(r["TIME_PERIOD"])
        except (TypeError, ValueError):
            skip_val += 1
            continue
        td = (r.get("TREATY_DATE") or "").strip() or None
        key = (payer, partner, typ, year)
        rank = (_tdate_rank(td), rate)   # rate tie-break keeps ties deterministic too
        if key not in best or rank > best[key][0]:
            best[key] = (rank, rate, td)

    con.execute("BEGIN")
    con.execute("DELETE FROM oecd_treaty_wht")   # full refresh — no stale corridors linger
    for (payer, partner, typ, year), (_, rate, td) in best.items():
        con.execute(
            "INSERT INTO oecd_treaty_wht"
            "(payer_iso,partner_iso,income_type,rate,year,treaty_date,source_slug,dataset,official_url,fetched) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (payer, partner, typ, rate, year, td,
             "oecd", "DSD_WHT@DF_WHT_TREATY", EXPLORER_URL, today))
    ins = len(best)
    con.commit()

    n = con.execute("SELECT COUNT(*) FROM oecd_treaty_wht").fetchone()[0]
    pairs = con.execute("SELECT COUNT(*) FROM (SELECT DISTINCT payer_iso, partner_iso "
                        "FROM oecd_treaty_wht)").fetchone()[0]
    years = [r[0] for r in con.execute("SELECT DISTINCT year FROM oecd_treaty_wht ORDER BY year")]
    ok = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()

    print(f"inserted/updated: {ins}  (table now {n} rows, {pairs} corridors, years {years})")
    print(f"skipped: {skip_area} rows with unmapped areas ({len(unmapped)} areas, "
          f"outside the 147-country catalog), {skip_val} non-numeric values")
    print(f"integrity_check: {ok}")
    return 0 if ok == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
