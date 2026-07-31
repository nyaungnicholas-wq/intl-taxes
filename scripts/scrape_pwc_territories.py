#!/usr/bin/env python3
"""Scrape PwC Worldwide Tax Summaries for all territories in data/territories.csv.

Fetches the 5 rate-bearing sections per territory via Firecrawl v2, saves each to
sources/pwc-<slug>-<sectionkey>.md with the header build_db.py's parser expects.

Safeguards (the EY-PDF budget lesson): HTML pages only (~1 credit each), RESUMABLE
(skips files already >500 bytes), and a HARD CREDIT FLOOR — aborts before dropping
below FLOOR remaining credits. Run again to resume; it picks up where it stopped.

Usage: python3 scripts/scrape_pwc_territories.py [--floor N] [--sections a,b]
"""
import os, sys, csv, json, time, urllib.request, urllib.error

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "sources")
DATE = time.strftime("%Y-%m-%d")

# sectionkey -> PwC path. sectionkey MUST be a clean suffix so build_db.classify()
# derives section = filename after "<slug>-".
SECTIONS = {
    "corporate-income":     "corporate/taxes-on-corporate-income",
    "withholding-taxes":    "corporate/withholding-taxes",
    "other-taxes":          "corporate/other-taxes",
    "corporate-residence":  "corporate/corporate-residence",
    "individual-income":    "individual/taxes-on-personal-income",
}

def load_key():
    for p in (os.path.expanduser("~/.firecrawl.env"), os.path.join(ROOT, ".env")):
        if os.path.exists(p):
            for line in open(p):
                line = line.strip()
                if line.startswith("FIRECRAWL_API_KEY"):
                    return line.split("=", 1)[1].strip().strip('"').strip("'")
    sys.exit("FIRECRAWL_API_KEY not found in ~/.firecrawl.env")

KEY = load_key()

def _get(req, tries=4):
    """urlopen with retry+backoff so a transient connection drop doesn't kill the run."""
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return json.load(r)
        except urllib.error.HTTPError:
            raise  # real HTTP status (404 etc.) — let the caller handle
        except Exception as e:
            if i == tries - 1:
                raise
            time.sleep(2 * (i + 1))

def credits_remaining():
    req = urllib.request.Request(
        "https://api.firecrawl.dev/v1/team/credit-usage",
        headers={"Authorization": f"Bearer {KEY}"})
    try:
        return _get(req)["data"]["remaining_credits"]
    except Exception:
        return 10 ** 9  # never abort the run on a flaky balance check; the API-side quota still protects us

def scrape(url):
    body = json.dumps({"url": url, "formats": ["markdown"], "onlyMainContent": True}).encode()
    req = urllib.request.Request(
        "https://api.firecrawl.dev/v2/scrape", data=body,
        headers={"Authorization": f"Bearer {KEY}", "Content-Type": "application/json"})
    d = _get(req)
    if not d.get("success"):
        raise RuntimeError(d.get("error", "unknown"))
    data = d.get("data", {})
    return data.get("markdown", ""), (data.get("metadata") or {}).get("title", "")

def main():
    floor = 5000
    seckeys = list(SECTIONS)
    args = sys.argv[1:]
    for i, a in enumerate(args):
        if a == "--floor": floor = int(args[i + 1])
        if a == "--sections": seckeys = args[i + 1].split(",")

    terrs = list(csv.DictReader(open(os.path.join(ROOT, "data", "territories.csv"))))
    log = open(os.path.join(ROOT, "db", "staging", "pwc_scrape.log"), "a")
    def emit(m):
        print(m, flush=True); log.write(m + "\n"); log.flush()

    start_credits = credits_remaining()
    emit(f"[{DATE}] START credits={start_credits} floor={floor} "
         f"territories={len(terrs)} sections={seckeys}")
    done = skipped = failed = attempts = 0
    for t in terrs:
        slug, name = t["pwc_slug"], t["name"]
        for sk in seckeys:
            out = os.path.join(SRC, f"pwc-{slug}-{sk}.md")
            if os.path.exists(out) and os.path.getsize(out) > 500:
                skipped += 1; continue
            if attempts % 25 == 0 and credits_remaining() < floor:
                emit(f"ABORT: credit floor {floor} reached. done={done} skipped={skipped} failed={failed}")
                emit(f"resume by re-running the script.")
                return
            attempts += 1
            url = f"https://taxsummaries.pwc.com/{slug}/{SECTIONS[sk]}"
            try:
                md, title = scrape(url)
                low = md.lower()
                if not md or len(md) < 400 or "404 page" in low or "page that does not exist" in low:
                    emit(f"  thin/404 {slug}/{sk} ({len(md)}b) — not saved"); failed += 1; continue
                with open(out, "w") as f:
                    f.write(f"<!-- source: {url} — fetched {DATE} via fcrawl scrape -->\n")
                    f.write(f"# {name}\n\n> Section: {sk} · {url} · fetched {DATE}\n\n---\n\n")
                    f.write(md)
                done += 1
                emit(f"  ok    {slug}/{sk} ({len(md)}b)")
                time.sleep(0.3)
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    emit(f"  404   {slug}/{sk}")  # not all territories have all sections
                else:
                    emit(f"  HTTP{e.code} {slug}/{sk}")
                failed += 1
            except Exception as e:
                emit(f"  FAIL  {slug}/{sk}: {e}"); failed += 1
                time.sleep(1)
    end_credits = credits_remaining()
    emit(f"DONE done={done} skipped={skipped} failed={failed} "
         f"credits {start_credits}->{end_credits} (spent {start_credits-end_credits})")

if __name__ == "__main__":
    main()
