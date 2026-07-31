#!/usr/bin/env python3
"""Ingest genuinely-HTML primary sources via Firecrawl (1 credit each).

Deliberately NOT for the large OECD/UN/BEPS/TPG PDFs — those are per-page metered
in Firecrawl (the documented budget trap) and must go via curl+pypdf instead.

Covers: binding EU directives (VAT + Pillar Two) and landmark CJEU judgments,
all served as HTML by EUR-Lex at /legal-content/EN/TXT/HTML/?uri=CELEX:<id>.
Saves to sources/<slug>.md with the header build_db.py's parser reads. Resumable.
"""
import os, sys, json, time, urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "sources")
DATE = time.strftime("%Y-%m-%d")

# (slug, CELEX id, human title, authority)
DOCS = [
    ("eurlex-vat-directive-2006-112", "32006L0112",
     "Council Directive 2006/112/EC — the common system of VAT (VAT Directive)", "EUR-Lex / EU Council"),
    ("eurlex-pillar-two-directive-2022-2523", "32022L2523",
     "Council Directive (EU) 2022/2523 — global minimum level of taxation (Pillar Two)", "EUR-Lex / EU Council"),
    ("cjeu-cadbury-schweppes-c196-04", "62004CJ0196",
     "Cadbury Schweppes (C-196/04) — CFC rules & wholly artificial arrangements", "CJEU"),
    ("cjeu-halifax-c255-02", "62002CJ0255",
     "Halifax (C-255/02) — abuse of law in VAT", "CJEU"),
    ("cjeu-marks-spencer-c446-03", "62003CJ0446",
     "Marks & Spencer (C-446/03) — cross-border group loss relief", "CJEU"),
    ("cjeu-t-danmark-c116-16", "62016CJ0116",
     "T Danmark (C-116/16) — beneficial ownership & abuse (dividends, Danish cases)", "CJEU"),
    ("cjeu-n-luxembourg-c115-16", "62016CJ0115",
     "N Luxembourg 1 (C-115/16) — beneficial ownership & abuse (interest, Danish cases)", "CJEU"),
    ("cjeu-deister-juhler-c504-16", "62016CJ0504",
     "Deister Holding / Juhler Holding (C-504/16, C-613/16) — anti-treaty-shopping", "CJEU"),
]

def load_key():
    for p in (os.path.expanduser("~/.firecrawl.env"), os.path.join(ROOT, ".env")):
        if os.path.exists(p):
            for line in open(p):
                if line.strip().startswith("FIRECRAWL_API_KEY"):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("FIRECRAWL_API_KEY not found")

KEY = load_key()

def scrape(url):
    body = json.dumps({"url": url, "formats": ["markdown"], "onlyMainContent": False}).encode()
    req = urllib.request.Request("https://api.firecrawl.dev/v2/scrape", data=body,
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=120) as r:
        d = json.load(r)
    if not d.get("success"):
        raise RuntimeError(d.get("error", "?"))
    return d.get("data", {}).get("markdown", "")

def main():
    done = skipped = failed = 0
    for slug, celex, title, authority in DOCS:
        out = os.path.join(SRC, f"{slug}.md")
        if os.path.exists(out) and os.path.getsize(out) > 2000:
            print("skip (have):", slug); skipped += 1; continue
        url = f"https://eur-lex.europa.eu/legal-content/EN/TXT/HTML/?uri=CELEX:{celex}"
        try:
            md = scrape(url)
            if len(md) < 2000:
                print(f"  thin {slug} ({len(md)}b) — not saved"); failed += 1; continue
            with open(out, "w") as f:
                f.write(f"<!-- source: {url} — fetched {DATE} via fcrawl scrape -->\n")
                f.write(f"# {title}\n\n> Authority: {authority} · CELEX {celex} · {url} · fetched {DATE}\n\n---\n\n")
                f.write(md)
            print(f"  ok {slug} ({len(md)}b)"); done += 1
            time.sleep(0.4)
        except Exception as e:
            print(f"  FAIL {slug}: {e}"); failed += 1
    print(f"DONE done={done} skipped={skipped} failed={failed}")

if __name__ == "__main__":
    main()
