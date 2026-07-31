"""Promote OECD STATUTORY rates from the `stats` table into `tax_rates`.

Goal: grow Browse's rate coverage beyond the current 49 distinct countries by
promoting clean, dated, LATEST-year OECD statutory values for countries NOT already
present in `tax_rates`.

Sources promoted (both from OECD, source_slug='oecd' in `stats`):
  * CIT      — dataset "OECD Corporate Tax Statistics - Statutory CIT rates (Table II.1)
               [DSD_TAX_CIT@DF_CIT, MEASURE=CIT_C]", indicator
               "Combined corporate income tax rate (central + sub-central) - Statutory".
  * VAT_GST  — dataset "consumption_tax_trends", indicator "VAT/GST standard rate".

Rules (conservative; skip anything ambiguous):
  * Only promote countries whose ISO3 (used in `stats`) maps to an ISO2 via the app's
    own country resolver (app.db.COUNTRIES). Unmappable ISO3 are skipped.
  * Take the LATEST year with a non-null value per country.
  * CIT is the primary driver of new-country coverage: promote CIT for every mappable
    country NOT already in `tax_rates`.
  * VAT_GST is added ONLY for those newly-added countries (so we never touch or duplicate
    a country already in tax_rates) and only where OECD has a VAT/GST value for it.
  * source_slug='oecd'; note cites the exact OECD dataset + statutory measure + year.

Idempotent: deletes any prior rows for (iso, tax_type, source_slug='oecd') before insert,
so re-runs don't duplicate. Never touches non-oecd tax_rates rows or any other table.

Run:  ./.venv/bin/python scripts/promote_oecd_statutory_rates.py   (from web/backend)
"""
import os, sys
from datetime import date
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import sqlite3
from app.db import db_path
from app import db as appdb

FETCHED = date.today().isoformat()

CIT_DS = ("OECD Corporate Tax Statistics - Statutory CIT rates (Table II.1) "
          "[DSD_TAX_CIT@DF_CIT, MEASURE=CIT_C]")
CIT_IND = "Combined corporate income tax rate (central + sub-central) - Statutory"
VAT_DS = "consumption_tax_trends"
VAT_IND = "VAT/GST standard rate"


def _fmt_rate(v):
    """Render a numeric rate cleanly: integers without trailing .0, else up to 2 dp."""
    if float(v).is_integer():
        return str(int(round(v)))
    return f"{v:.2f}".rstrip("0").rstrip(".")


def latest_by_country(con, dataset, indicator):
    """Return {iso3: (year, value, country_name)} — latest non-null year per country."""
    rows = con.execute(
        "SELECT country, iso, year, value FROM stats "
        "WHERE source_slug='oecd' AND dataset=? AND indicator=? AND value IS NOT NULL "
        "ORDER BY iso, year", (dataset, indicator)).fetchall()
    out = {}
    for r in rows:
        cur = out.get(r["iso"])
        if cur is None or r["year"] > cur[0]:
            out[r["iso"]] = (r["year"], r["value"], r["country"])
    return out


def main():
    con = sqlite3.connect(db_path())
    con.row_factory = sqlite3.Row
    try:
        iso3_to_iso2 = {i3: i2 for (_n, i2, i3) in appdb.COUNTRIES}
        iso2_to_name = {i2: n for (n, i2, _i3) in appdb.COUNTRIES}

        existing = {r["iso"] for r in con.execute("SELECT DISTINCT iso FROM tax_rates")}
        before_cty = len(existing)

        cit = latest_by_country(con, CIT_DS, CIT_IND)
        vat = latest_by_country(con, VAT_DS, VAT_IND)

        # 1) CIT for mappable countries not already in tax_rates.
        cit_new, cit_skipped_unmapped = [], []
        new_isos = set()
        for iso3, (yr, val, cname) in cit.items():
            iso2 = iso3_to_iso2.get(iso3)
            if not iso2:
                cit_skipped_unmapped.append((iso3, cname))
                continue
            if iso2 in existing or iso2 in new_isos:
                continue
            name = iso2_to_name.get(iso2, cname)
            note = (f"Combined statutory CIT rate (central + sub-central), OECD Corporate Tax "
                    f"Statistics Table II.1 (statutory measure CIT_C), {yr}.")
            cit_new.append((name, iso2, "CIT", note, _fmt_rate(val), str(yr), "oecd", FETCHED))
            new_isos.add(iso2)

        # 2) VAT_GST only for the newly-added countries where OECD has a value.
        vat_new = []
        for iso3, (yr, val, cname) in vat.items():
            iso2 = iso3_to_iso2.get(iso3)
            if not iso2 or iso2 not in new_isos:
                continue
            name = iso2_to_name.get(iso2, cname)
            note = f"Standard VAT/GST rate, OECD Consumption Tax Trends, {yr}."
            vat_new.append((name, iso2, "VAT_GST", note, _fmt_rate(val), str(yr), "oecd", FETCHED))

        # Idempotency: clear any prior oecd rows for the ISOs/types we are about to write.
        target = [(r[1], r[2]) for r in cit_new + vat_new]
        for iso2, ttype in target:
            con.execute("DELETE FROM tax_rates WHERE iso=? AND tax_type=? AND source_slug='oecd'",
                        (iso2, ttype))

        con.executemany(
            "INSERT INTO tax_rates(country,iso,tax_type,note,rate_pct,tax_year,source_slug,fetched) "
            "VALUES(?,?,?,?,?,?,?,?)", cit_new + vat_new)
        con.commit()

        after_cty = con.execute("SELECT COUNT(DISTINCT iso) FROM tax_rates").fetchone()[0]
        print(f"OK — tax_rates distinct countries: {before_cty} -> {after_cty}")
        print(f"  CIT rows added: {len(cit_new)} (new countries)")
        print(f"  VAT_GST rows added: {len(vat_new)} (subset of those new countries)")
        print(f"  Unmappable OECD CIT ISO3 skipped: {len(cit_skipped_unmapped)}")
        print("  New CIT countries:",
              ", ".join(f"{r[1]}={r[4]}%" for r in sorted(cit_new, key=lambda x: x[1])))
        print("  Unmapped skipped:",
              ", ".join(f"{i3}({n})" for i3, n in sorted(cit_skipped_unmapped)))
    finally:
        con.close()


if __name__ == "__main__":
    main()
