#!/usr/bin/env python3
"""Build / update the local international-tax SQLite knowledge base.

Usage:
  python3 scripts/build_db.py            # rebuild schema + ingest existing files
  python3 scripts/build_db.py staging    # ADD db/staging/** into the existing DB (no drop)

DB lives at db/taxkb.db (gitignored, private). Full-text search via FTS5.
"""
import os, re, sys, csv, glob, sqlite3

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, "db", "taxkb.db")

def _load_known_countries():
    """PwC slug -> (iso2, name). Read from data/territories.csv (147 territories);
    fall back to the original 8 deep economies if the file is missing."""
    path = os.path.join(ROOT, "data", "territories.csv")
    if os.path.exists(path):
        out = {}
        for row in csv.DictReader(open(path, encoding="utf-8")):
            out[row["pwc_slug"]] = (row["iso2"], row["name"])
        if out:
            return out
    return {
        "united-states": ("US", "United States"), "united-kingdom": ("GB", "United Kingdom"),
        "germany": ("DE", "Germany"), "france": ("FR", "France"), "ireland": ("IE", "Ireland"),
        "netherlands": ("NL", "Netherlands"), "singapore": ("SG", "Singapore"),
        "united-arab-emirates": ("AE", "United Arab Emirates"),
    }

KNOWN_COUNTRIES = _load_known_countries()
# longest slug first so e.g. "democratic-republic-of-the-congo" wins over a shorter prefix.
_KC_ORDER = sorted(KNOWN_COUNTRIES, key=len, reverse=True)
SOURCE_PREFIX = {
    "pwc": "pwc-tax-summaries", "deloitte": "deloitte-dits", "ey": "ey-tax-guides",
    "oecd": "oecd", "ibfd": "ibfd", "imf": "imf", "worldbank": "worldbank",
    "wb": "worldbank", "kpmg": "kpmg-tax",
}
SOURCES = [
    ("pwc-tax-summaries", "PwC Worldwide Tax Summaries", "https://taxsummaries.pwc.com/", "free"),
    ("ey-tax-guides", "EY Worldwide Tax Guides", "https://www.ey.com/en_gl/technical/tax-guides", "free"),
    ("oecd", "OECD", "https://www.oecd.org/en/topics/taxation.html", "free/api"),
    ("imf", "IMF", "https://www.imf.org/en/home", "free/api"),
    ("worldbank", "World Bank", "https://www.worldbank.org/ext/en/home", "free/api"),
    ("deloitte-dits", "Deloitte International Tax Source", "https://dits.deloitte.com/", "free-js-gated"),
    ("kpmg-tax", "KPMG Tax", "https://kpmg.com/xx/en/what-we-do/services/tax.html", "mixed"),
    ("ibfd", "IBFD", "https://www.ibfd.org/", "paywall"),
    ("eurlex", "EUR-Lex (EU primary law)", "https://eur-lex.europa.eu/", "free/official"),
    ("cjeu", "Court of Justice of the EU — case law", "https://curia.europa.eu/", "free/official"),
]

def conn():
    os.makedirs(os.path.dirname(DB), exist_ok=True)
    c = sqlite3.connect(DB)
    c.execute("PRAGMA journal_mode=WAL")
    return c

def init_schema(c):
    c.executescript("""
    DROP TABLE IF EXISTS sources; DROP TABLE IF EXISTS pages; DROP TABLE IF EXISTS pages_fts;
    DROP TABLE IF EXISTS tax_rates; DROP TABLE IF EXISTS country_refs; DROP TABLE IF EXISTS stats;
    CREATE TABLE sources(slug TEXT PRIMARY KEY, name TEXT, url TEXT, access_model TEXT, profile_md TEXT);
    CREATE TABLE pages(id INTEGER PRIMARY KEY, source_slug TEXT, country_iso TEXT, country TEXT,
                       section TEXT, url TEXT, title TEXT, fetched TEXT, kind TEXT, markdown TEXT);
    CREATE VIRTUAL TABLE pages_fts USING fts5(title, body, country, section, source_slug, page_id UNINDEXED);
    CREATE TABLE tax_rates(country TEXT, iso TEXT, tax_type TEXT, note TEXT, rate_pct TEXT,
                           tax_year TEXT, source_slug TEXT, fetched TEXT);
    CREATE TABLE country_refs(iso TEXT PRIMARY KEY, country TEXT, basis TEXT, headline_cit TEXT, last_updated TEXT);
    CREATE TABLE stats(source_slug TEXT, dataset TEXT, indicator TEXT, country TEXT, iso TEXT,
                       year INTEGER, value REAL, unit TEXT, fetched TEXT);
    -- these are NEVER dropped — survive data rebuilds (config, auth, history, feed).
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS users(email TEXT PRIMARY KEY, role TEXT NOT NULL DEFAULT 'dev', added_at TEXT, added_by TEXT);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT, created_at TEXT, expires_at TEXT);
    CREATE TABLE IF NOT EXISTS audit_log(id INTEGER PRIMARY KEY AUTOINCREMENT, ts TEXT, email TEXT, action TEXT, detail TEXT);
    CREATE TABLE IF NOT EXISTS pending_codes(email TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER DEFAULT 0, created_at TEXT);
    CREATE TABLE IF NOT EXISTS feed_items(id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT, title TEXT, url TEXT UNIQUE, summary TEXT, published TEXT, published_ts REAL, fetched TEXT, topic TEXT);
    -- per-user chat history (multi-turn conversations on the Ask page).
    CREATE TABLE IF NOT EXISTS conversations(id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL,
                       title TEXT, created_at TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL,
                       role TEXT NOT NULL, content TEXT, response_json TEXT, created_at TEXT);
    CREATE INDEX IF NOT EXISTS idx_conversations_email ON conversations(email, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, id);
    -- cached LLM "second reader" verdicts for the fact double-check (QC) process.
    CREATE TABLE IF NOT EXISTS fact_qc(iso TEXT, fact_key TEXT, family TEXT, value TEXT,
                       status TEXT, note TEXT, checked_at TEXT, PRIMARY KEY(iso, fact_key, family));
    -- covering index for per-country structured-fact lookups (coverage + every answer).
    CREATE INDEX IF NOT EXISTS idx_stats_lookup ON stats(source_slug, iso, indicator);
    CREATE INDEX IF NOT EXISTS idx_tax_rates_iso ON tax_rates(iso);
    """)

def classify(fname):
    """filename (no ext) -> (source_slug, iso, country, section)"""
    base = re.sub(r"\.md$", "", fname)
    parts = base.split("-")
    src = SOURCE_PREFIX.get(parts[0], None)
    iso = country = section = None
    rest = "-".join(parts[1:])
    for cslug in _KC_ORDER:
        if rest == cslug or rest.startswith(cslug + "-"):
            ci, cn = KNOWN_COUNTRIES[cslug]
            iso, country = ci, cn
            section = rest[len(cslug):].strip("-") or None
            break
    if src is None:
        # countries/<iso>-<slug>.md style
        if len(parts[0]) == 2 and rest in KNOWN_COUNTRIES:
            src = "synthesized"; iso, country = KNOWN_COUNTRIES[rest]
        else:
            src = parts[0]
    return src, iso, country, section

def parse_md(path):
    txt = open(path, encoding="utf-8", errors="replace").read()
    head = txt[:1200]
    url = (re.search(r"https?://[^\s)\]]+", head) or [None])
    url = url.group(0) if hasattr(url, "group") else None
    tm = re.search(r"^title:\s*(.+)$", head, re.M) or re.search(r"^#\s+(.+)$", head, re.M)
    title = tm.group(1).strip() if tm else os.path.basename(path)
    fm = re.search(r"fetched:?\s*(\d{4}-\d{2}-\d{2})", head) or re.search(r"(\d{4}-\d{2}-\d{2})", head)
    fetched = fm.group(1) if fm else "2026-06-28"
    return url, title, fetched, txt

def add_page(c, source_slug, iso, country, section, url, title, fetched, kind, md):
    cur = c.execute(
        "INSERT INTO pages(source_slug,country_iso,country,section,url,title,fetched,kind,markdown) VALUES(?,?,?,?,?,?,?,?,?)",
        (source_slug, iso, country, section, url, title, fetched, kind, md))
    pid = cur.lastrowid
    c.execute("INSERT INTO pages_fts(title,body,country,section,source_slug,page_id) VALUES(?,?,?,?,?,?)",
              (title or "", md or "", country or "", section or "", source_slug or "", pid))

def ingest_existing(c):
    # sources + profiles
    prof = {}
    for p in glob.glob(os.path.join(ROOT, "research/sources/*-profile.md")):
        slug = re.sub(r"-profile$", "", os.path.basename(p)[:-3])
        prof[slug] = open(p, encoding="utf-8", errors="replace").read()
    for slug, name, url, access in SOURCES:
        c.execute("INSERT OR REPLACE INTO sources VALUES(?,?,?,?,?)", (slug, name, url, access, prof.get(slug, "")))
    # profile pages (searchable)
    for p in sorted(glob.glob(os.path.join(ROOT, "research/sources/*-profile.md"))):
        slug = re.sub(r"-profile$", "", os.path.basename(p)[:-3])
        url, title, fetched, md = parse_md(p)
        add_page(c, slug, None, None, "profile", url, "PROFILE: " + title, fetched, "profile", md)
    # raw archive
    for p in sorted(glob.glob(os.path.join(ROOT, "sources/*.md"))):
        src, iso, country, section = classify(os.path.basename(p))
        url, title, fetched, md = parse_md(p)
        add_page(c, src, iso, country, section, url, title, fetched, "raw", md)
    # synthesized country pages
    for p in sorted(glob.glob(os.path.join(ROOT, "countries/*.md"))):
        if os.path.basename(p) == "_index.md": continue
        src, iso, country, section = classify(os.path.basename(p))
        url, title, fetched, md = parse_md(p)
        add_page(c, "synthesized", iso, country, "country-reference", url, title, fetched, "country", md)
        bm = re.search(r"taxation_basis:\s*(.+)", md) or re.search(r"basis[^\n]*?:\s*(.+)", md, re.I)
        if iso:
            c.execute("INSERT OR REPLACE INTO country_refs VALUES(?,?,?,?,?)",
                      (iso, country, (bm.group(1).strip() if bm else ""), "", fetched))
    # synthesis docs
    for p in sorted(glob.glob(os.path.join(ROOT, "research/*.md"))):
        if os.path.basename(p) == "_index.md": continue
        url, title, fetched, md = parse_md(p)
        add_page(c, "synthesis", None, None, "synthesis", url, title, fetched, "synthesis", md)
    # rates
    rp = os.path.join(ROOT, "data/tax-rates.csv")
    if os.path.exists(rp):
        for row in csv.DictReader(open(rp, encoding="utf-8")):
            c.execute("INSERT INTO tax_rates VALUES(?,?,?,?,?,?,?,?)",
                      (row.get("country"), row.get("iso"), row.get("tax_type"), row.get("bracket_or_note"),
                       row.get("rate_pct"), row.get("tax_year"), row.get("source_slug"), row.get("fetched")))

def ingest_staging(c):
    sdir = os.path.join(ROOT, "db/staging")
    n_stats = n_pages = 0
    for csvf in glob.glob(os.path.join(sdir, "**/*.csv"), recursive=True):
        try:
            for row in csv.DictReader(open(csvf, encoding="utf-8")):
                yr = row.get("year")
                try: yr = int(float(yr)) if yr not in (None, "", "NA") else None
                except: yr = None
                val = row.get("value")
                try: val = float(val) if val not in (None, "", "NA", "..") else None
                except: val = None
                c.execute("INSERT INTO stats VALUES(?,?,?,?,?,?,?,?,?)",
                          (row.get("source"), row.get("dataset"), row.get("indicator"), row.get("country"),
                           row.get("iso"), yr, val, row.get("unit"), "2026-06-28"))
                n_stats += 1
        except Exception as e:
            print("  ! skip", csvf, e)
    for p in glob.glob(os.path.join(sdir, "**/pages/*.md"), recursive=True):
        src = os.path.basename(os.path.dirname(os.path.dirname(p)))
        url, title, fetched, md = parse_md(p)
        add_page(c, SOURCE_PREFIX.get(src, src), None, None, "document", url, title, fetched, "staged", md)
        n_pages += 1
    print(f"  staging: +{n_stats} stat rows, +{n_pages} pages")

def report(c):
    for tbl in ("sources", "pages", "tax_rates", "country_refs", "stats"):
        n = c.execute(f"SELECT COUNT(*) FROM {tbl}").fetchone()[0]
        print(f"  {tbl:14} {n}")

if __name__ == "__main__":
    c = conn()
    if len(sys.argv) > 1 and sys.argv[1] == "staging":
        ingest_staging(c)
    else:
        init_schema(c); ingest_existing(c)
    c.commit()
    print("DB:", DB)
    report(c)
    c.close()
