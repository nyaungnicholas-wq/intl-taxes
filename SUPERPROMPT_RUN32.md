# SUPER PROMPT — Run 32: "Always-Current, Every-Country TaxLens"

**Mission (from owner):** Research every country's international tax from trusted
websites → ingest into the Sources/KB so TaxLens's knowledge deepens → make the
Sources tab LIVE (auto-detects when tax law changes; no human re-prompting) →
re-verify everything end-to-end as a real user → confirm the chatbot can help with
ANY international-tax scenario.

## Phase 1 — EVERY-COUNTRY RESEARCH → KB
- For each of the 147 KB countries, fetch authoritative pages (PwC Worldwide Tax
  Summaries corporate/individual pages; government tax-authority pages where open;
  OECD country pages) using FREE plain HTTP first, Firecrawl only as fallback.
- Write verbatim `sources/<slug>.md` (url/authority/fetched header — provenance rule),
  then ingest into `db/taxkb.db` pages+FTS WITHOUT touching runtime tables.
- Target: measurably more pages/countries with >5 pages depth. Never invent; skip
  blocked sources and record skips.

## Phase 2 — LIVE SOURCES (self-updating)
- New `app/watch.py`: a `source_watch` table (url, country_iso, authority, last_hash,
  last_checked, last_changed) seeded from the KB's source URLs + the trusted-feed list.
- `check_all()`: re-fetch each watched URL (free HTTP), hash content, on change →
  record a `source_updates` row (what changed, when) and mark the country stale.
- API: `GET /api/sources/updates` (recent changes) + `POST /api/sources/watch/refresh`
  (admin, rate-limited). Sources tab UI: a "Live updates" panel showing law/source
  changes as they're detected.
- Scheduler: `web/watch-sources.sh` + launchd/cron doc (same pattern as the news feed)
  → runs without any human prompting. THIS is the "tax law changed" alarm.

## Phase 3 — RE-CHECK EVERYTHING + REAL-USER TEST
- Gates: import, test_trust 20/20, eval 72/72, scenario eval, build/tsc.
- API user-journey: login-code flow, ask (new-country question), treaty (new corridor),
  browse rates (new country), feed digest, orchestrate, vision endpoint — all live.
- Browser: log in as a real user and click through every tab; verify no errors.

## Phase 4 — CHATBOT: ANY INTL-TAX SCENARIO
- Battery of diverse scenarios (holding structures, WHT corridors, PE, VAT, Pillar Two,
  expat PIT, unknown jurisdictions) against /api/ask + /api/orchestrate + /api/scenario.
- Must be grounded+cited, honest on gaps, live mode. Failures get fixed or documented.

**Rules:** provenance-first; never overclaim; DB backup before writes; runtime tables
preserved; all gates green at the end.
