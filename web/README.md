# TaxLens — Grounded Tax-Research Assistant

A web app that answers tax questions **only** from your vetted knowledge base
(`../db/taxkb.db`), cross-checks each fact across **independent sources**, and
shows the exact source + page for every figure. A fact is **Verified** only when
2+ independent publisher families agree; single-source facts are flagged; if a
question isn't in your sources, it says so — it never guesses.

## Run
```bash
./run.sh          # starts backend (:8077) + frontend (:5173)
# open http://localhost:5173
```
Or separately:
```bash
# backend
cd backend && python3 -m venv .venv && ./.venv/bin/pip install -r requirements.txt
./.venv/bin/uvicorn app.main:app --port 8077
# frontend
cd frontend && npm install && npm run dev
```

## Mock vs Live (Gemini)
- **Mock (default):** no key needed. Deterministic, fully grounded answers built
  from the structured corroboration engine — great for demos.
- **Live:** add a Google Gemini key and the assistant writes the prose answer,
  constrained to the retrieved evidence only (told never to use outside knowledge).
  The corroboration badges + citations stay deterministic either way.

**Secrets** (the Gemini key, the Gmail SMTP app password) live **only** in the
gitignored `backend/.env` (`chmod 600`) — **never in the DB**. The non-secret
**model** id lives in the DB `settings` table (the admin console manages it there).
Set them with:
```bash
./set-gemini-key.sh                          # prompts (hidden) → backend/.env
./set-gemini-key.sh --smtp                   # Gmail SMTP app password → backend/.env
./set-gemini-key.sh --model gemini-2.5-flash # model id → DB (non-secret)
../bin/taxkb config list                      # shows DB settings (secret keys are refused from the DB)
```
`config.get_setting` reads the DB first, then falls back to these env vars. The model
takes effect on the **next question**; the **key is loaded from `.env` at startup, so
restart the backend after changing it**. The header pill shows **Demo mode** / **Live**.

> Secrets-at-rest were moved out of `db/taxkb.db` on 2026-06-30 (it stored the key +
> SMTP password in plaintext). See [SECURITY.md](SECURITY.md).

## How it works
```
Question ─▶ FastAPI /api/ask
              ├─ detect country, retrieve structured rate facts (tax_rates + OECD/EY stats)
              ├─ FTS passages across independent source families
              ├─ corroborate: a fact is Verified iff ≥2 independent families agree
              └─ answer  (mock = deterministic | live = Gemini, evidence-only)
            ─▶ React UI: corroboration banner · claims w/ expandable citations · passages
```
- **Backend:** `backend/app/` — `retrieval.py` (search), `corroborate.py` (the 2-source
  rule), `gemini.py` (env-gated), `main.py` (API). Reads the SQLite DB **read-only**.
- **Frontend:** `frontend/src/` — Vite + React + TS + Tailwind. `pages/AskPage` is the
  hero; `SourcesPage`, `BrowsePage`. Design: EB Garamond + Lato, blue/amber, light+dark.
- **Contract:** [CONTRACT.md](CONTRACT.md) — API shapes, status semantics, design tokens.

## Notes
- The DB stays **local and private** (read-only, never shipped). To deploy publicly
  you'd move the data to a hosted store and add auth — see CONTRACT.md.
- Coverage today: the 5 ingested free sources (PwC headline rates for 8 majors, EY
  guides, OECD/IMF/World Bank stats). Full PwC (148 countries) awaits the Firecrawl
  credit reset. Not tax advice.
