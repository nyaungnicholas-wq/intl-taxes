---
title: TaxLens
emoji: 🌐
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 8080
pinned: false
---

# International Taxes — Reference Knowledge Base

A structured, searchable reference built from authoritative web sources on
international / cross-border taxation. Raw pages get scraped in, synthesized into
clean topic + country notes, and distilled into structured data (rates, treaties,
deadlines).

**Status:** scaffold ready · awaiting source URLs
**Created:** 2026-06-28

---

## How this is organized

| Folder / file | What lives here |
|---|---|
| [`SOURCES.md`](SOURCES.md) | Master manifest of every website ingested — URL, what it covers, scrape status, date. **The single source of truth for provenance.** |
| `sources/` | Raw scraped content, one markdown file per page/site (verbatim, lightly cleaned). Never edited for meaning — this is the archive. |
| `research/` | Synthesized **topic** notes (e.g. permanent establishment, treaty tie-breakers, Pillar Two). Cross-country, concept-first. |
| `countries/` | Synthesized **per-country** reference pages (residency rules, rates, filing, treaties). One file per country. |
| `data/` | Structured datasets — CSV/JSON of tax rates, treaties, deadlines. Machine-readable, citation-tagged. |
| `templates/` | Capture + page templates so every note has the same shape. |
| [`GLOSSARY.md`](GLOSSARY.md) | International-tax terminology (PE, DTA, WHT, CFC, BEPS, Pillar Two…). |
| [`AGENT_VISION_ADDENDUM.md`](AGENT_VISION_ADDENDUM.md) | Gap additions from the 2026-07-01 external agent-research report — KG ontology, vector retrieval, missing domain modules, new sources (#9–#17), MVP criteria, compliance layer, open-questions register. Companion to `web/BEYOND_SEARCH_ROADMAP.md`. |

## Workflow (per website you give me)

1. **Log it** in `SOURCES.md` (URL, topic, status `queued`).
2. **Scrape** it (Firecrawl or Chrome) → save verbatim to `sources/<slug>.md` with a header block (URL, fetched date, authority).
3. **Synthesize** the relevant facts into the right `research/` topic note and/or `countries/` page — every claim tagged with its source slug.
4. **Extract** any hard numbers (rates, thresholds, dates) into `data/`.
5. **Mark** the source `done` in `SOURCES.md`.

## Ground rules

- **Provenance always.** Every fact in `research/` and `countries/` carries a `[source: <slug>]` tag pointing back to `sources/`.
- **Verbatim archive is sacred.** `sources/` files are never rewritten — if a page changes, re-scrape to a new dated file.
- **Dates matter in tax.** Every rate/threshold note records the tax year it applies to and the fetch date (rules change yearly).
- **Not tax advice.** This is a research reference, not professional advice — flagged on synthesized pages.
