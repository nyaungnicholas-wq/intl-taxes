# TaxLens News Feed — Trusted Sources & Freshness

The **Feed** tab pulls international-tax news from trusted publishers, grades each by
credibility, ranks it, and (with an AI key) writes the "why it matters" digest. It is
**free** — all sources are open RSS/Atom or Google News, no paid API, no keys.

---

## The sources (all verified live-accessible)

### Direct publisher feeds — named, verbatim
These are pulled by their exact publisher name (`backend/app/feed.py` → `RSS_FEEDS` / `ATOM_FEEDS`):

| Source | Type | Why it's trusted |
|---|---|---|
| **Tax Foundation** | RSS | Leading independent US tax think tank |
| **Accounting Today** | RSS | Major accounting/tax trade press |
| **Thomson Reuters Tax** | RSS | Global professional-tax newswire |
| **Tax Justice Network** | RSS | Well-known international tax-policy research NGO |
| **ITEP** (Inst. on Taxation & Economic Policy) | RSS | Respected US tax-policy research org |
| **HMRC** (GOV.UK) | Atom | UK tax authority — official releases |
| **HM Treasury** (GOV.UK) | Atom | UK finance ministry — official releases |

### Wider web — via Google News (aggregator)
`QUERIES` (24 topics: international tax, Pillar Two, transfer pricing, BEPS, withholding
tax, EU tax directive, IRS/HMRC guidance, GILTI/FDII, CBAM, tax-court rulings, …) hit
**Google News RSS**, which surfaces the original publisher for every item — Reuters,
Bloomberg, the FT, CNBC, government wires, **Deloitte / KPMG / PwC / EY**, **International
Tax Review**, and specialist regional press. Each item keeps its real publisher label so
the credibility grader can rate it.

> **No social/forums.** Reddit and other forums were removed. `feed.py` also keeps a
> defensive "downrank social sources" classifier so any stray forum link that comes
> through Google News is graded low.

### What I *can't* add (blocked / paywalled — tested and rejected)
IRS newsroom, IMF, OECD, EU Taxation, IBFD, Bloomberg Tax, Tax Notes, Law360, ICAEW,
CIOT/Tax Adviser, Brookings, Tax Policy Center, ATO, CRA — these either block automated
requests (403), have no working public feed (404), or sit behind a paywall. Most of their
*content* still reaches the feed indirectly through **Google News**.

---

## How it stays "always the newest"

1. **Every source is inherently recent** — RSS/Atom feeds and Google News return latest-first.
2. **Recency ranking + window filter** — items store a `published_ts`; the UI filters to a
   7-day / 30-day window and ranks by recency + importance, so old items fall off.
3. **Retention prune** — `refresh()` deletes items past the retention window on every run.
4. **Refresh triggers:**
   - **Manual:** the **"Refresh"** button on the Feed tab (`POST /api/feed/refresh`).
   - **Scheduled (recommended for "always fresh"):** run `web/refresh-feed.sh` on a timer.

### Turn on hands-off auto-refresh (macOS `launchd`, every 3 hours)
Create `~/Library/LaunchAgents/com.taxlens.feed.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.taxlens.feed</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>/Users/natalienyaung/claude code/intl-taxes/web/refresh-feed.sh</string>
  </array>
  <key>StartInterval</key><integer>10800</integer>  <!-- every 3h -->
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/tmp/taxlens-feed.log</string>
  <key>StandardErrorPath</key><string>/tmp/taxlens-feed.err</string>
</dict></plist>
```
Then: `launchctl load ~/Library/LaunchAgents/com.taxlens.feed.plist`
(Linux server: a cron line `0 */3 * * * /path/to/web/refresh-feed.sh` does the same.)

---

## Adding more sources later
Edit `backend/app/feed.py`:
- **A new RSS feed:** add `("<feed-url>", "<Publisher Name>")` to `RSS_FEEDS`.
- **A new Atom feed** (many `gov.uk` departments expose `.atom`): add to `ATOM_FEEDS`.
- **A new topic** (broadens Google-News coverage): add a phrase to `QUERIES`.

**Always test a candidate feed first** — most tax sites block bots. Quick check:
```bash
curl -sL -A "Mozilla/5.0" "<feed-url>" | grep -c "<item\|<entry"   # >0 = usable
```
Then run `./web/refresh-feed.sh` and confirm the new source appears in the Feed.

---

## Live source watch (law-change detection)

Separate from the news feed, `backend/app/watch.py` watches the KB's **own authority
pages** (the URLs the answers cite — PwC WWTS et al.) and flags when their *content*
changes, which is the earliest practical signal that a rate/rule may have moved.

**How it works**
1. **Seeding** — `seed_from_kb()` picks up to **2 URLs per jurisdiction** from the KB's
   `pages` table, preferring the two most change-sensitive sections: **withholding
   taxes** and **corporate income (CIT)**. Idempotent (keyed on URL) — re-runs add only
   new pages.
2. **Checking** — `check_all(N)` re-fetches up to N watched pages per pass (plain
   stdlib urllib, browser UA, 15 s timeout, 3 MB size cap), **oldest-checked first**,
   so successive runs stagger through the full watchlist. It hashes the page's
   *extracted text* (tags/scripts stripped, whitespace collapsed) with SHA-256 — so
   markup churn, ad rotation, and nonces don't false-positive.
3. **Detection** — a changed hash records a `source_updates` row
   ("source content changed — review for law changes") and rolls
   `last_hash` / `last_changed`. The first-ever check of a URL just baselines the
   hash (no false alert). A detection is a **review signal**, not a confirmed law
   change — open the page and compare before touching the KB.

**Storage** — two self-healing tables in the KB: `source_watch` (the watchlist:
url, country, authority, last hash + timestamps) and `source_updates` (the detections).

**API**
- `GET /api/sources/updates` (signed-in) — latest 50 detections + watchlist stats.
- `POST /api/sources/watch/refresh` (admin, 2/hour) — re-seed + one 60-page pass.

**Scheduled (recommended):** run `web/watch-sources.sh` on a timer — it re-seeds and
checks 80 pages per pass. Create `~/Library/LaunchAgents/com.taxlens.watch.plist`:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>com.taxlens.watch</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>/Users/natalienyaung/claude code/intl-taxes/web/watch-sources.sh</string>
  </array>
  <key>StartInterval</key><integer>21600</integer>  <!-- every 6h -->
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>/tmp/taxlens-watch.log</string>
  <key>StandardErrorPath</key><string>/tmp/taxlens-watch.err</string>
</dict></plist>
```
Then: `launchctl load ~/Library/LaunchAgents/com.taxlens.watch.plist`
(Linux server: `0 */6 * * * /path/to/web/watch-sources.sh` does the same.)

At ~294 watched pages (147 jurisdictions × 2) and 80 checks per 6-hour pass, every
page is re-checked roughly **once a day** — while each individual run stays light
(≤80 polite, capped fetches).
