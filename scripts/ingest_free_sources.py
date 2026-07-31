#!/usr/bin/env python3
"""Ingest three FREE, independent tax-data families into the TaxLens KB.

Adds Tax Foundation, Eurostat, and ICTD rows to `stats` (and registers them in
`sources`) so headline facts gain additional INDEPENDENT corroboration:

  - Tax Foundation -> statutory corporate income tax (CIT), standard VAT/GST,
    top personal income tax.
  - Eurostat       -> total tax revenue (% of GDP) [LIVE JSON API] + standard
    VAT rates for EU members [curated].
  - ICTD (GRD)     -> total tax revenue (% of GDP) macro context.

Design notes:
  * stdlib only in the script (urllib, csv, json, sqlite3, os, sys, datetime,
    time, io, subprocess). A secondary fetch path may shell out to the global
    `fcrawl` Firecrawl CLI; that's optional and failure there just falls through.
  * Live-FIRST per source: each source tries real official/public endpoints
    first (urllib with a real browser User-Agent, ~15s timeouts, then `fcrawl`
    as a secondary path). On success the live rows load with provenance
    dataset='live:<url>'. On any failure the source falls back to the curated
    CSV of REAL published figures (data/free-sources-curated.csv), tagged
    dataset='curated'. Each source is wrapped so a blocked host can NEVER abort
    the run or corrupt existing rows.
  * Eurostat revenue (gov_10a_taxag, %GDP) is live via the REST JSON API.
    Eurostat VAT standard rates are NOT exposed as a statistical cube, so VAT
    stays curated (we do not invent a dataset code).
  * Tax Foundation CIT is attempted from the public TaxFoundation/data GitHub
    repo. We only ADOPT live CIT if it is recent enough (>= MIN_LIVE_YEAR);
    their public world-CIT CSV currently tops out at 2014, so the freshness gate
    keeps the current curated 2024 figures rather than loading stale rates that
    would contradict every other family. Never invents values either way.
  * ICTD (GRD) revenue %GDP is attempted from the UNU-WIDER Government Revenue
    Dataset as redistributed in machine-readable form by Our World in Data
    (the GRD is open/free; OWID republishes "taxes incl. social contributions,
    % of GDP" by ISO-3). Falls back to curated GRD figures.
  * Idempotent / re-runnable: each source's existing `stats` rows are DELETEd
    before its fresh rows are inserted, so running twice never duplicates.
  * ISO-3 in the `iso` column (matches OECD/IMF/World Bank convention) so the
    retrieval queries can match by ISO-3.
  * Handles the live WAL DB another process may hold: WAL + busy_timeout +
    one retry on "database is locked".

Run:  python3 scripts/ingest_free_sources.py
"""
import os
import io
import sys
import csv
import json
import time
import sqlite3
import datetime
import subprocess
import urllib.request
import urllib.error

# Live rows are only ADOPTED if at least this recent; otherwise we keep curated
# REAL figures rather than load stale rates that would contradict other families.
MIN_LIVE_YEAR = 2020
HTTP_TIMEOUT = 15
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.environ.get("TAXKB_DB") or os.path.join(ROOT, "db", "taxkb.db")
CURATED_CSV = os.path.join(ROOT, "data", "free-sources-curated.csv")
TODAY = datetime.date.today().isoformat()

# name / ISO-2 / ISO-3 — mirrors COUNTRIES in web/backend/app/db.py so we can
# resolve any of name/ISO-2/ISO-3 to the ISO-3 stored in `stats.iso`.
COUNTRIES = [
    ("United States", "US", "USA"), ("United Kingdom", "GB", "GBR"), ("Germany", "DE", "DEU"),
    ("France", "FR", "FRA"), ("Ireland", "IE", "IRL"), ("Netherlands", "NL", "NLD"),
    ("Singapore", "SG", "SGP"), ("United Arab Emirates", "AE", "ARE"), ("Switzerland", "CH", "CHE"),
    ("Luxembourg", "LU", "LUX"), ("Belgium", "BE", "BEL"), ("Spain", "ES", "ESP"), ("Italy", "IT", "ITA"),
    ("Portugal", "PT", "PRT"), ("Austria", "AT", "AUT"), ("Sweden", "SE", "SWE"), ("Denmark", "DK", "DNK"),
    ("Finland", "FI", "FIN"), ("Norway", "NO", "NOR"), ("Poland", "PL", "POL"), ("Greece", "GR", "GRC"),
    ("Canada", "CA", "CAN"), ("Mexico", "MX", "MEX"), ("Brazil", "BR", "BRA"), ("Argentina", "AR", "ARG"),
    ("Australia", "AU", "AUS"), ("New Zealand", "NZ", "NZL"), ("Japan", "JP", "JPN"), ("China", "CN", "CHN"),
    ("Hong Kong", "HK", "HKG"), ("India", "IN", "IND"), ("South Korea", "KR", "KOR"), ("Indonesia", "ID", "IDN"),
    ("Malaysia", "MY", "MYS"), ("Thailand", "TH", "THA"), ("Vietnam", "VN", "VNM"), ("Philippines", "PH", "PHL"),
    ("Saudi Arabia", "SA", "SAU"), ("Qatar", "QA", "QAT"), ("Israel", "IL", "ISR"), ("Turkey", "TR", "TUR"),
    ("South Africa", "ZA", "ZAF"), ("Nigeria", "NG", "NGA"), ("Egypt", "EG", "EGY"), ("Cyprus", "CY", "CYP"),
    ("Malta", "MT", "MLT"), ("Estonia", "EE", "EST"), ("Hungary", "HU", "HUN"), ("Czechia", "CZ", "CZE"),
    ("Romania", "RO", "ROU"), ("Bermuda", "BM", "BMU"), ("Cayman Islands", "KY", "CYM"),
]
_NAME2ISO3 = {n.lower(): i3 for (n, i2, i3) in COUNTRIES}
_ISO2_2_ISO3 = {i2: i3 for (n, i2, i3) in COUNTRIES}
# Eurostat geo codes are ISO-2-ish (EL=Greece, UK=United Kingdom); map the EU set we use.
_EUROSTAT2ISO3 = {
    "BE": "BEL", "DE": "DEU", "IE": "IRL", "FR": "FRA", "NL": "NLD", "ES": "ESP", "IT": "ITA",
    "PT": "PRT", "AT": "AUT", "SE": "SWE", "DK": "DNK", "FI": "FIN", "PL": "POL", "EL": "GRC",
    "GR": "GRC", "LU": "LUX", "CY": "CYP", "MT": "MLT", "EE": "EST", "HU": "HUN", "CZ": "CZE",
    "RO": "ROU",
}

SOURCES = [
    ("tax-foundation", "Tax Foundation", "https://taxfoundation.org/", "free"),
    ("eurostat", "Eurostat", "https://ec.europa.eu/eurostat", "free/api"),
    ("ictd", "ICTD Government Revenue Dataset",
     "https://www.ictd.ac/dataset/grd-government-revenue-dataset/", "free"),
]


# ---------------------------------------------------------------------------
# HTTP / fetch helpers (stdlib urllib first; fcrawl CLI as secondary path)
# ---------------------------------------------------------------------------
def http_get(url, timeout=HTTP_TIMEOUT):
    """GET a URL with a real browser UA. Returns bytes, or None on any failure."""
    try:
        req = urllib.request.Request(url, headers={
            "User-Agent": UA,
            "Accept": "text/csv,application/json,text/plain,*/*",
        })
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    except (urllib.error.URLError, urllib.error.HTTPError, OSError, ValueError) as e:
        print(f"  ! GET failed ({type(e).__name__}: {str(e)[:90]}) for {url[:90]}")
        return None


def fcrawl_scrape(url, timeout=60):
    """Secondary path: shell out to the global `fcrawl` CLI to fetch a page as
    text. Returns str (markdown/text) or None. Never raises into the caller."""
    try:
        out = subprocess.run(
            ["fcrawl", "scrape", url],
            capture_output=True, text=True, timeout=timeout, check=False)
    except (FileNotFoundError, subprocess.TimeoutExpired, OSError) as e:
        print(f"  ! fcrawl unavailable ({type(e).__name__}) for {url[:80]}")
        return None
    txt = (out.stdout or "").strip()
    if out.returncode != 0 or not txt or txt.startswith("ERROR"):
        return None
    return txt


def parse_csv_bytes(data):
    """Parse CSV bytes (utf-8-sig tolerant) into a list of dict rows. [] on failure."""
    if not data:
        return []
    try:
        text = data.decode("utf-8-sig")
    except (UnicodeDecodeError, AttributeError):
        try:
            text = data.decode("latin-1")
        except Exception:
            return []
    try:
        return list(csv.DictReader(io.StringIO(text)))
    except (csv.Error, ValueError):
        return []


# ---------------------------------------------------------------------------
# DB helpers (WAL-aware, one retry on lock)
# ---------------------------------------------------------------------------
def connect_rw():
    con = sqlite3.connect(DB, timeout=10)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA journal_mode=WAL")
    con.execute("PRAGMA busy_timeout=5000")
    return con


def with_retry(fn):
    """Run fn(con); on 'database is locked' close, wait, retry exactly once."""
    con = connect_rw()
    try:
        return fn(con)
    except sqlite3.OperationalError as e:
        if "locked" not in str(e).lower():
            raise
        try:
            con.rollback()
        except Exception:
            pass
        con.close()
        print("  ! database locked — retrying once after 2s")
        time.sleep(2)
        con = connect_rw()
        return fn(con)
    finally:
        try:
            con.close()
        except Exception:
            pass


def register_sources(con):
    for slug, name, url, access in SOURCES:
        con.execute("INSERT OR REPLACE INTO sources(slug,name,url,access_model,profile_md) "
                    "VALUES(?,?,?,?,COALESCE((SELECT profile_md FROM sources WHERE slug=?), ''))",
                    (slug, name, url, access, slug))
    con.commit()


def replace_stats(con, slug, rows):
    """rows = list of (dataset, indicator, country, iso3, year, value, unit). Idempotent per slug."""
    con.execute("DELETE FROM stats WHERE source_slug=?", (slug,))
    con.executemany(
        "INSERT INTO stats(source_slug,dataset,indicator,country,iso,year,value,unit,fetched) "
        "VALUES(?,?,?,?,?,?,?,?,?)",
        [(slug, d, ind, ctry, iso3, yr, val, unit, TODAY) for (d, ind, ctry, iso3, yr, val, unit) in rows])
    con.commit()
    return len(rows)


# ---------------------------------------------------------------------------
# Curated CSV fallback loader
# ---------------------------------------------------------------------------
def load_curated(slug):
    """Return rows for a slug from the curated CSV: (dataset,indicator,country,iso3,year,value,unit).

    Curated rows are tagged dataset='curated: <citation>' so provenance clearly
    distinguishes a fallback row from a 'live:<url>' row while preserving the
    published-source citation carried in the CSV's `note` column."""
    rows = []
    if not os.path.exists(CURATED_CSV):
        return rows
    with open(CURATED_CSV, encoding="utf-8") as fh:
        reader = csv.DictReader(r for r in fh if not r.lstrip().startswith("#"))
        for r in reader:
            if (r.get("source_slug") or "").strip() != slug:
                continue
            try:
                val = float(r["value"])
            except (TypeError, ValueError):
                val = None
            try:
                yr = int(float(r["year"]))
            except (TypeError, ValueError):
                yr = None
            note = (r.get("note") or "").strip()
            dataset = f"curated: {note}" if note else "curated"
            rows.append((dataset, r["indicator"].strip(), r["country"].strip(),
                         r["iso3"].strip(), yr, val, (r.get("unit") or "").strip()))
    return rows


# ---------------------------------------------------------------------------
# Eurostat LIVE: total tax revenue (% of GDP) — dataset gov_10a_taxag
# ---------------------------------------------------------------------------
EUROSTAT_GEOS = ["DE", "FR", "IE", "NL", "BE", "ES", "IT", "PT", "AT", "SE",
                 "DK", "FI", "PL", "EL", "LU", "CY", "MT", "EE", "HU", "CZ", "RO"]


def fetch_eurostat_revenue():
    """Live Eurostat tax-revenue %GDP. Returns (rows, ok). rows=(dataset,indicator,country,iso3,year,value,unit)."""
    base = ("https://ec.europa.eu/eurostat/api/dissemination/statistics/1.0/data/"
            "gov_10a_taxag?format=JSON&unit=PC_GDP&sector=S13"
            "&na_item=D2_D5_D91_D61_M_D995")
    # Try the two most recent likely-complete years.
    for y in (2023, 2022):
        url = base + "&time=" + str(y) + "".join("&geo=" + g for g in EUROSTAT_GEOS)
        raw = http_get(url, timeout=30)
        if not raw:
            continue
        try:
            doc = json.loads(raw.decode("utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            print(f"  ! Eurostat revenue {y} parse failed: {type(e).__name__}")
            continue
        values = doc.get("value") or {}
        if not values:
            continue
        idx = (doc.get("dimension", {}).get("geo", {}).get("category", {}).get("index") or {})
        labels = (doc.get("dimension", {}).get("geo", {}).get("category", {}).get("label") or {})
        pos2geo = {v: k for k, v in idx.items()}
        prov = f"live:{url.split('?')[0]} (gov_10a_taxag, total tax revenue incl. soc. contributions, %GDP, {y})"
        rows = []
        for pos_str, val in values.items():
            try:
                pos = int(pos_str)
            except ValueError:
                continue
            geo = pos2geo.get(pos)
            if not geo:
                continue
            iso3 = _EUROSTAT2ISO3.get(geo)
            if not iso3:
                continue
            country = labels.get(geo) or geo
            rows.append((prov, "Tax revenue (% of GDP)", country, iso3, y, float(val), "% of GDP"))
        if rows:
            print(f"  Eurostat revenue: LIVE — {len(rows)} rows for {y} (gov_10a_taxag JSON API)")
            return rows, True
    return [], False


# ---------------------------------------------------------------------------
# Tax Foundation LIVE: statutory corporate income tax, per country, per year.
# Public data repo github.com/TaxFoundation/data. We try the world-CIT CSV first
# (country names + corporateTaxRate fraction), then the OECD-source CIT table.
# Live rows are only ADOPTED if recent enough (>= MIN_LIVE_YEAR); the public
# world CSV currently stops at 2014, so the gate keeps curated 2024 figures.
# ---------------------------------------------------------------------------
TF_WORLD_CIT_URL = ("https://raw.githubusercontent.com/TaxFoundation/data/master/"
                    "world-corporate-tax-rates-and-gdp/world-corporate-tax-rates.csv")
TF_OECD_CIT_URL = ("https://raw.githubusercontent.com/TaxFoundation/data/master/"
                   "OECD-corporate-income-tax-rates/"
                   "TABLE_II_1_corp_income_tax_rates_OECD_source.csv")


def _tf_latest_per_country(recs):
    """recs = list of (name, year:int, rate_pct:float). Keep the latest year per country."""
    best = {}
    for name, yr, rate in recs:
        if name not in best or yr > best[name][0]:
            best[name] = (yr, rate)
    return best


def fetch_tax_foundation_cit():
    """Live Tax Foundation statutory CIT. Returns (rows, ok, latest_year). Rows only
    returned when the freshest live year >= MIN_LIVE_YEAR (else caller keeps curated)."""
    # --- Candidate 1: world-corporate-tax-rates.csv (rate is a fraction 0..1) ---
    data = http_get(TF_WORLD_CIT_URL)
    src_url = TF_WORLD_CIT_URL
    recs = []
    for r in parse_csv_bytes(data):
        name = (r.get("country") or "").strip()
        iso3 = _NAME2ISO3.get(name.lower())
        raw = (r.get("corporateTaxRate") or "").strip()
        yr = (r.get("year") or "").strip()
        if not iso3 or not raw or not yr.isdigit():
            continue
        try:
            rate = float(raw)
        except ValueError:
            continue
        rate = rate * 100.0 if rate <= 1.0 else rate  # fraction -> percent
        recs.append((name, int(yr), rate))

    # --- Candidate 2: OECD-source CIT table (combined rate already in percent) ---
    if not recs:
        data = http_get(TF_OECD_CIT_URL)
        src_url = TF_OECD_CIT_URL
        for r in parse_csv_bytes(data):
            if (r.get("Targeted") or "").strip().upper() == "Y":
                continue  # keep the combined (non-targeted) standard rate
            iso3 = (r.get("COU") or "").strip()
            name = (r.get("Country") or "").strip()
            yr = (r.get("Year") or "").strip()
            raw = (r.get("Value") or "").strip()
            if iso3 not in _ISO2_2_ISO3.values() and iso3 not in {i3 for (_, _, i3) in COUNTRIES}:
                # still allow it through if the name resolves
                if not _NAME2ISO3.get(name.lower()):
                    continue
            if not yr.isdigit() or not raw:
                continue
            try:
                rate = float(raw)
            except ValueError:
                continue
            recs.append((name, int(yr), rate))

    if not recs:
        print("  ! Tax Foundation CIT: no live records fetched")
        return [], False, None

    latest = _tf_latest_per_country(recs)
    max_year = max(yr for (yr, _) in latest.values())
    if max_year < MIN_LIVE_YEAR:
        print(f"  ! Tax Foundation CIT: live data fetched but stale "
              f"(latest year {max_year} < {MIN_LIVE_YEAR}); keeping curated")
        return [], False, max_year

    prov = f"live:{src_url}"
    rows = []
    for name, (yr, rate) in latest.items():
        iso3 = _NAME2ISO3.get(name.lower())
        if not iso3:
            continue
        rows.append((prov, "Statutory corporate income tax rate", name, iso3,
                     yr, round(rate, 2), "%"))
    print(f"  Tax Foundation CIT: LIVE — {len(rows)} rows (latest year {max_year})")
    return rows, True, max_year


# ---------------------------------------------------------------------------
# ICTD (GRD) LIVE: total tax revenue incl. social contributions, % of GDP.
# The ICTD/UNU-WIDER Government Revenue Dataset is open & free; UNU-WIDER blocks
# direct file GETs, so we use the same GRD series as redistributed in stable,
# machine-readable CSV form by Our World in Data (ISO-3 keyed, to 2023).
# ---------------------------------------------------------------------------
ICTD_GRD_URLS = [
    "https://ourworldindata.org/grapher/tax-revenues-as-a-share-of-gdp-unu-wider.csv?v=1&csvType=full",
    "https://ourworldindata.org/grapher/tax-revenues-as-a-share-of-gdp-unu-wider.csv",
]


def _ictd_rows_from_csv(recs, src_url):
    """recs = OWID GRD dict rows. Keep latest year per country in our COUNTRIES set."""
    valcol = "Taxes including social contributions"
    by_iso = {}
    for r in recs:
        iso3 = (r.get("Code") or "").strip()
        yr = (r.get("Year") or "").strip()
        raw = (r.get(valcol) or "").strip()
        if iso3 not in {i3 for (_, _, i3) in COUNTRIES} or not yr.isdigit() or not raw:
            continue
        try:
            val = float(raw)
        except ValueError:
            continue
        y = int(yr)
        if iso3 not in by_iso or y > by_iso[iso3][0]:
            name = (r.get("Entity") or "").strip()
            by_iso[iso3] = (y, val, name)
    prov = f"live:{src_url.split('?')[0]} (UNU-WIDER GRD, taxes incl. social contributions, %GDP)"
    rows = []
    for iso3, (y, val, name) in by_iso.items():
        rows.append((prov, "Tax revenue (% of GDP)", name, iso3, y, round(val, 2), "% of GDP"))
    return rows


def fetch_ictd_revenue():
    """Live ICTD/UNU-WIDER GRD revenue %GDP. Returns (rows, ok)."""
    for url in ICTD_GRD_URLS:
        recs = parse_csv_bytes(http_get(url))
        if recs:
            rows = _ictd_rows_from_csv(recs, url)
            if rows:
                yrs = sorted({r[4] for r in rows})
                print(f"  ICTD (GRD): LIVE — {len(rows)} rows "
                      f"(years {yrs[0]}–{yrs[-1]}, UNU-WIDER GRD via OWID)")
                return rows, True
    # Secondary path: fcrawl the OWID CSV endpoint directly.
    txt = fcrawl_scrape(ICTD_GRD_URLS[-1])
    if txt:
        recs = parse_csv_bytes(txt.encode("utf-8"))
        rows = _ictd_rows_from_csv(recs, ICTD_GRD_URLS[-1]) if recs else []
        if rows:
            print(f"  ICTD (GRD): LIVE (via fcrawl) — {len(rows)} rows")
            return rows, True
    return [], False


# ---------------------------------------------------------------------------
# Per-source builders
# ---------------------------------------------------------------------------
def build_tax_foundation():
    """Returns (rows, path_label)."""
    cit_rows, live_ok, _ = fetch_tax_foundation_cit()
    if live_ok and cit_rows:
        # Live gives CIT only; VAT/GST + top PIT have no fresh free TF feed, so
        # keep those curated families alongside the live CIT (no duplicate CIT).
        extra = [r for r in load_curated("tax-foundation")
                 if "corporate" not in (r[1] or "").lower()]
        rows = cit_rows + extra
        print(f"  Tax Foundation: LIVE CIT ({len(cit_rows)}) + CURATED VAT/PIT ({len(extra)}) "
              f"= {len(rows)} rows")
        return rows, "LIVE CIT (GitHub TaxFoundation/data) + CURATED VAT/PIT"
    rows = load_curated("tax-foundation")
    print(f"  Tax Foundation: CURATED — {len(rows)} rows "
          "(CIT / VAT-GST / top personal; published 2024 figures)")
    return rows, "CURATED — 2024 published figures (live CIT unavailable/stale)"


def build_eurostat():
    """Returns (rows, path_label)."""
    rows, live_ok = fetch_eurostat_revenue()
    if not live_ok:
        # fall back to curated tax-revenue rows tagged 'eurostat' if any exist
        rev_fallback = [r for r in load_curated("eurostat") if "% of gdp" in (r[6] or "").lower()]
        rows.extend(rev_fallback)
        print(f"  Eurostat revenue: CURATED fallback — {len(rev_fallback)} rows")
    # VAT standard rates are always curated (Eurostat has no statistical VAT cube).
    vat_rows = [r for r in load_curated("eurostat") if "vat" in (r[1] or "").lower()]
    rows.extend(vat_rows)
    print(f"  Eurostat VAT: CURATED — {len(vat_rows)} rows (standard VAT rates, EU members)")
    path = ("LIVE revenue (gov_10a_taxag JSON API) + CURATED VAT" if live_ok
            else "CURATED revenue + CURATED VAT (live API unavailable)")
    print(f"  Eurostat fetch path: {path}")
    return rows, path


def build_ictd():
    """Returns (rows, path_label)."""
    rows, live_ok = fetch_ictd_revenue()
    if live_ok and rows:
        return rows, "LIVE — UNU-WIDER GRD revenue %GDP (via OWID CSV)"
    rows = load_curated("ictd")
    print(f"  ICTD (GRD): CURATED — {len(rows)} rows "
          "(total tax revenue % of GDP; ICTD GRD figures)")
    return rows, "CURATED — GRD tax revenue %GDP (live unavailable)"


def safe_build(name, fn, slug):
    """Run a builder; on ANY unexpected error fall back to curated so a blocked
    host can never abort the run. Returns (rows, path_label)."""
    try:
        return fn()
    except Exception as e:  # noqa: BLE001 — defensive: never let one source abort the run
        print(f"  ! {name} builder errored ({type(e).__name__}: {str(e)[:100]}); "
              f"falling back to curated")
        rows = load_curated(slug)
        return rows, f"CURATED — fallback after error ({type(e).__name__})"


# ---------------------------------------------------------------------------
def main():
    if not os.path.exists(DB):
        print(f"ERROR: KB not found at {DB}", file=sys.stderr)
        sys.exit(1)
    print(f"Ingesting free sources into {DB}")
    print(f"  fetched date: {TODAY}")

    tf_rows, tf_path = safe_build("Tax Foundation", build_tax_foundation, "tax-foundation")
    es_rows, es_path = safe_build("Eurostat", build_eurostat, "eurostat")
    ic_rows, ic_path = safe_build("ICTD", build_ictd, "ictd")

    def do(con):
        register_sources(con)
        n_tf = replace_stats(con, "tax-foundation", tf_rows)
        n_es = replace_stats(con, "eurostat", es_rows)
        n_ic = replace_stats(con, "ictd", ic_rows)
        return n_tf, n_es, n_ic

    n_tf, n_es, n_ic = with_retry(do)

    print("\n=== Summary ===")
    print(f"  tax-foundation : {n_tf} rows  (path: {tf_path})")
    print(f"  eurostat       : {n_es} rows  (path: {es_path})")
    print(f"  ictd           : {n_ic} rows  (path: {ic_path})")
    print(f"  total          : {n_tf + n_es + n_ic} rows loaded into stats")
    print("Done. Re-running is safe (rows are replaced per source).")


if __name__ == "__main__":
    main()
