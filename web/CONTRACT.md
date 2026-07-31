# TaxLens — Frontend Build Contract

The React frontend is built against this fixed API + design system. Backend runs at
`http://localhost:8077`. Frontend (Vite) runs at `http://localhost:5173` and proxies `/api` → `:8077`.

## Product
A grounded tax-research assistant. User asks a tax question → the assistant answers **only**
from a vetted knowledge base (PwC, EY, OECD, IMF, World Bank), and a fact is **Verified**
only when **2+ independent sources** agree. Every figure shows its exact source + locator.
Trust and provenance are the whole point — make citations and the corroboration state the hero.

## API

### `POST /api/ask`  body `{ "query": string, "conversation_id"?: number }`
Pass `conversation_id` to continue an existing thread (prior turns are fed to retrieval + the model so follow-ups resolve in context); omit it to start a new thread. The response always includes the `conversation_id` it was saved to.
```jsonc
{
  "query": "What is the corporate tax rate in Ireland?",
  "mode": "mock",                       // "live" when a Gemini key is set
  "country": "Ireland",                 // detected, or null
  "answer": "…prose, may contain [PwC]/[OECD] tags and newlines…",
  "not_found": false,                   // true → show a clear "not in your sources" state
  "claims": [                           // structured, corroborated facts (the hero)
    {
      "text": "Corporate income tax (CIT) rate — Ireland: 12.5",
      "fact_key": "CIT",
      "status": "verified",             // "verified" | "single_source" | "unverified"
      "source_families": ["OECD", "PwC"],
      "citations": [
        { "source": "PwC", "source_slug": "pwc-tax-summaries",
          "locator": "PwC Worldwide Tax Summaries — Ireland (2026)",
          "url": "https://taxsummaries.pwc.com/ireland",
          "snippet": "12.5% trading income / 25% non-trading…", "value": "12.5" }
      ]
    }
  ],
  "passages": [                         // supporting full-text snippets (independent families only)
    { "source": "PwC", "source_slug": "pwc-tax-summaries", "page_id": 57,
      "country": "Ireland", "section": "corporate-income",
      "title": "…", "url": "…", "snippet": "…<match context>…" }
  ],
  "macro_context": [                    // optional revenue stats for context
    { "family": "World Bank", "source_slug": "worldbank",
      "indicator": "Tax revenue (% of GDP)", "value": 20.1, "year": 2023, "country": "Ireland" }
  ],
  "corroboration": { "verified_claims": 2, "total_claims": 6, "families_used": ["EY","OECD","PwC"], "family_count": 3 },
  "conversation_id": 12               // thread this answer was saved to
}
```

### Chat history (per-user; ownership enforced by session email)
- `GET /api/conversations` → `[{ id, title, created_at, updated_at }]` (most-recent first)
- `GET /api/conversations/{id}` → `{ id, title, created_at, updated_at, messages: [{ id, role: "user"|"assistant", content, response: AskResponse|null, created_at }] }`
- `PATCH /api/conversations/{id}`  body `{ "title": string }` → `{ ok: true }`
- `DELETE /api/conversations/{id}` → `{ ok: true }`

### Worked example (on `/api/ask`, `/api/explain`, `/api/treaty`)
Responses may include a grounded, deterministic `worked_example` (or `null`) — a numeric
illustration computed from a corroborated rate (never invented):
```jsonc
"worked_example": {
  "fact_key": "CIT", "label": "Corporate income tax", "rate": 12.5,
  "base": 1000000, "amount": 125000, "currency": "EUR",
  "families": ["OECD","PwC"], "status": "verified",
  "narrative": "A company with €1,000,000 of taxable profit pays about €125,000 of CIT at 12.5% [OECD, PwC]."
}
```
On `/api/treaty` it illustrates the treaty vs statutory withholding on the chosen payment type.

### Forms & rules (curated reference — NOT corroboration data)
Specific international-tax filing forms (US Form 5471/8992/W-8BEN-E, UK CT600, …) and granular
rules/concepts (CFC, Pillar Two, transfer pricing, …). Each row carries its issuing `authority`
and an `official_url`. Render as **reference** (authority chip + official link) — never a "Verified"
badge; this is deliberately separate from the 2+-family corroboration model.
- `GET /api/forms?country=US&category=&kind=` → `{ jurisdiction, iso, items:[FormRule] }` where
  `FormRule = { iso, jurisdiction, kind:"form"|"concept", code, name, category, purpose, applies_to, deadline, thresholds, authority, official_url, fact_keys:[…], notes }`
- `/api/ask`, `/api/explain`, `/api/treaty` also return `relevant_forms:[FormRule]` (matched to the
  detected country + topic) and an optional `forms_note` (AI one-liner grounded in those forms).

### Feed (live international-tax news)
- `GET /api/feed?source=&limit=` → `{ items:[{ source,title,url,summary,published,published_ts,topic,image_url }], count, last_refresh }`
- `POST /api/feed/refresh` → `{ added, count, last_refresh }`
- `GET /api/feed/digest` → AI "what's happening" digest `{ summary, highlights:[…], generated_at, model, mode, item_count, stale }` (cached or generated)
- `POST /api/feed/digest` → force-regenerate the digest (same shape)

### Other endpoints
- `GET /api/health` → `{ ok, mode, pages, stat_rows }`
- `GET /api/sources` → `[{ slug, name, url, access_model, family, pages, stat_rows }]`
- `GET /api/rates?country=IE` → `[{ country, iso, tax_type, note, rate_pct, tax_year, source_slug }]`
- `GET /api/stats?indicator=Statutory&country=IRL&limit=200` → `[{ source_slug, indicator, country, iso, year, value, unit }]`
- `GET /api/page/{id}` → `{ id, source_slug, country, section, url, title, fetched, markdown }`

## Status semantics (use everywhere a fact/claim appears)
| status | badge | meaning | color |
|---|---|---|---|
| `verified` | "Verified · N sources" | 2+ independent families agree | green `#16A34A` |
| `single_source` | "Single source" | only 1 family — show a caution | amber `#F59E0B` |
| `unverified` | "Unconfirmed" | no independent family | slate |
| `not_found:true` | "Not in your sources" | nothing matched; assistant did not guess | slate, prominent |

## Design system (authoritative research terminal)
- **Fonts:** headings **EB Garamond** (serif, authoritative); body **Lato**.
  `@import url('https://fonts.googleapis.com/css2?family=EB+Garamond:wght@400;500;600;700&family=Lato:wght@300;400;700&display=swap');`
- **Color tokens** (CSS vars; support light + dark via `data-theme`):
  - primary `#1E40AF`, primary-2 `#3B82F6`, accent/amber `#F59E0B`
  - verified `#16A34A`, warn `#F59E0B`, danger `#DC2626`
  - light: bg `#F8FAFC`, surface `#FFFFFF`, text `#0F172A`, muted `#475569`, border `#E2E8F0`
  - dark: bg `#0B1220`, surface `#111A2E`, text `#E2E8F0`, muted `#94A3B8`, border `#1E293B`
- **Style:** data-dense dashboard — KPI/stat cards, tables, drill-down. Minimal padding, grid layout.
  Effects: row hover highlight, hover tooltips, smooth 150–250ms transitions. Light & dark toggle.
- **Source family colors** (for chips): PwC `#D04A02`, EY `#FFE600`(on dark text), OECD `#0F4C81`,
  IMF `#1F6FB2`, World Bank `#002244`, Deloitte `#86BC25`. Use small monochrome chips, not logos.
- Anti-patterns to avoid: ornate decoration, emoji icons (use SVG/Lucide), low-contrast text, no filtering.

## Views to build
1. **Ask** (home): big search box, example questions, then the **Answer view** —
   prose answer + a prominent **Corroboration banner** (N verified / families used) +
   **Claims list** (each with status badge + expandable citations showing source · locator · value · snippet · link) +
   **Supporting passages** + **macro context**. Handle `not_found` and `mode: mock` (show a subtle "demo mode — add Gemini key" note).
2. **Sources**: cards from `/api/sources` (family, access model, page/stat counts, link out).
3. **Browse / Rates**: country picker → `/api/rates` table + `/api/stats` mini-charts (e.g. tax-revenue %GDP trend). Data-dense.

Header: product name **TaxLens**, nav (Ask · Sources · Browse), theme toggle, a small "mode" pill (live/mock).
