"""Read-only access to the private tax knowledge-base SQLite DB."""
import os, sqlite3, functools

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", ".."))
DEFAULT_DB = os.path.join(ROOT, "db", "taxkb.db")

def db_path():
    return os.environ.get("TAXKB_DB") or DEFAULT_DB

def connect():
    con = sqlite3.connect(f"file:{db_path()}?mode=ro", uri=True, check_same_thread=False)
    con.row_factory = sqlite3.Row
    con.execute("PRAGMA busy_timeout=3000")
    return con

def connect_rw():
    """Read-write connection (auth sessions, history, audit log).

    NEVER use WAL here. The production volume (Hugging Face Space /data) is an overlay
    filesystem that does not support WAL's shared-memory index; SQLite silently corrupts
    the DB on write there ("database disk image is malformed"). A rollback journal
    (TRUNCATE) is safe on every filesystem, and with a single uvicorn worker we don't need
    WAL's multi-process concurrency anyway. busy_timeout serialises the app's own writers
    (e.g. the background feed-refresh thread) instead."""
    con = sqlite3.connect(db_path(), check_same_thread=False)
    con.row_factory = sqlite3.Row
    try:
        con.execute("PRAGMA journal_mode=TRUNCATE")
    except sqlite3.DatabaseError:
        pass
    con.execute("PRAGMA busy_timeout=5000")
    return con

# Core country resolver (name / ISO2 / ISO3). Covers the common cross-border set;
# FTS still works for any country even if it's not listed here.
COUNTRIES = [
    ("United States","US","USA"),("United Kingdom","GB","GBR"),("Germany","DE","DEU"),
    ("France","FR","FRA"),("Ireland","IE","IRL"),("Netherlands","NL","NLD"),
    ("Singapore","SG","SGP"),("United Arab Emirates","AE","ARE"),("Switzerland","CH","CHE"),
    ("Luxembourg","LU","LUX"),("Belgium","BE","BEL"),("Spain","ES","ESP"),("Italy","IT","ITA"),
    ("Portugal","PT","PRT"),("Austria","AT","AUT"),("Sweden","SE","SWE"),("Denmark","DK","DNK"),
    ("Finland","FI","FIN"),("Norway","NO","NOR"),("Poland","PL","POL"),("Greece","GR","GRC"),
    ("Canada","CA","CAN"),("Mexico","MX","MEX"),("Brazil","BR","BRA"),("Argentina","AR","ARG"),
    ("Australia","AU","AUS"),("New Zealand","NZ","NZL"),("Japan","JP","JPN"),("China","CN","CHN"),
    ("Hong Kong","HK","HKG"),("India","IN","IND"),("South Korea","KR","KOR"),("Indonesia","ID","IDN"),
    ("Malaysia","MY","MYS"),("Thailand","TH","THA"),("Vietnam","VN","VNM"),("Philippines","PH","PHL"),
    ("Saudi Arabia","SA","SAU"),("Qatar","QA","QAT"),("Israel","IL","ISR"),("Turkey","TR","TUR"),
    ("South Africa","ZA","ZAF"),("Nigeria","NG","NGA"),("Egypt","EG","EGY"),("Cyprus","CY","CYP"),
    ("Malta","MT","MLT"),("Estonia","EE","EST"),("Hungary","HU","HUN"),("Czechia","CZ","CZE"),
    ("Romania","RO","ROU"),("Bermuda","BM","BMU"),("Cayman Islands","KY","CYM"),
]

def _extend_from_csv():
    """Merge the full PwC territory set (data/territories.csv, ~147) into COUNTRIES.
    Existing hardcoded entries win on ISO2 collision (they use common short names)."""
    import csv
    here = os.path.dirname(os.path.abspath(__file__))
    # Resolve across layouts: repo checkout (ROOT/data) for local dev, and the
    # Docker image where the app lives at /app/app and data is copied to /app/data.
    candidates = [
        os.path.join(ROOT, "data", "territories.csv"),
        os.path.join(here, "..", "data", "territories.csv"),
        "/app/data/territories.csv",
    ]
    path = next((p for p in candidates if os.path.exists(p)), None)
    if not path:
        return
    have = {i2 for (_, i2, _) in COUNTRIES}
    for row in csv.DictReader(open(path, encoding="utf-8")):
        i2 = row["iso2"]
        if i2 not in have:
            COUNTRIES.append((row["name"], i2, row["iso3"]))
            have.add(i2)

_extend_from_csv()

@functools.lru_cache(1)
def country_index():
    return [{"name": n, "iso2": i2, "iso3": i3} for (n, i2, i3) in COUNTRIES]
