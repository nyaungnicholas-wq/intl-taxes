---
title: TaxLens
emoji: 🌐
colorFrom: blue
colorTo: indigo
sdk: docker
app_port: 8080
pinned: false
---

# TaxLens: cited international tax research with treaty withholding rates

[![CI](https://github.com/nyaungnicholas-wq/intl-taxes/actions/workflows/ci.yml/badge.svg)](https://github.com/nyaungnicholas-wq/intl-taxes/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![Python 3.9+](https://img.shields.io/badge/python-3.9%2B-3776AB?logo=python&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-React-3178C6?logo=typescript&logoColor=white)

Open-source RAG app for cross-border tax questions: corporate and personal tax rates, withholding tax under double tax treaties, and country comparisons, answered only from a cited knowledge base.

![TaxLens landing page](docs/screenshot.png)

Cross-border tax answers that come only from a vetted knowledge base. Every figure is cited to its source and page, and a fact is marked **Verified** only when two or more independent publishers agree. If the sources don't cover a question, TaxLens says so instead of guessing.

The knowledge base covers 147 countries, built from OECD tax statistics, IRS treaty withholding tables and other primary sources. Not tax advice.

Built by [Nicholas Nyaung](https://nicholasnyaung.com).

## Features

- **Grounded answers.** Retrieves rate facts and passages from SQLite, checks them across independent source families, and answers from that evidence only.
- **Citations you can open.** Each claim shows its source, page and corroboration status: Verified, single-source, or not covered.
- **Treaty lookups and comparisons.** Withholding rates between treaty partners, and side-by-side country comparisons.
- **Works without an LLM key.** Demo mode builds deterministic answers from the corroboration engine. Add a key and the model writes the prose, still limited to the retrieved evidence.
- **Access control.** Two-step email sign-in, an allow-list with admin and dev roles, rate limiting, and encrypted storage for API keys.

## Quick start

You need Python 3.9+ and Node 18+.

**1. Get the code and the knowledge base.** The full database (about 115 MB) is attached to the [latest release](https://github.com/nyaungnicholas-wq/intl-taxes/releases/latest) rather than committed to git:

```bash
git clone https://github.com/nyaungnicholas-wq/intl-taxes.git
cd intl-taxes
gh release download kb-2026-12-07 -p taxkb.db -D db   # or download taxkb.db from the release page into db/
```

To build your own instead, `python scripts/build_db.py` creates the schema and a starter knowledge base (8 economies) from the files in the repo. The `scripts/ingest_*.py` scripts fetch the free sources listed in `SOURCES.md`; add them with `python scripts/build_db.py staging`.

Environment variables go in `web/backend/.env`; copy `web/backend/.env.example` to start. None are needed for a local demo-mode run.

**2. Start the backend** (port 8077):

```bash
cd web/backend
python -m venv .venv
source .venv/bin/activate          # Windows: .venv\Scripts\activate
pip install -r requirements.txt
export TAXLENS_LOCAL=1 TAXLENS_DEV_AUTH=1   # Windows: set TAXLENS_LOCAL=1 & set TAXLENS_DEV_AUTH=1
uvicorn app.main:app --port 8077
```

`TAXLENS_LOCAL` and `TAXLENS_DEV_AUTH` turn on a local sign-in bypass. They are for your own machine only: the server refuses to start with them outside a local setup.

**3. Start the frontend** in a second terminal (port 5173, proxies the API to 8077):

```bash
cd web/frontend
npm install
npm run dev
```

Open http://localhost:5173. On macOS or Linux, `web/run.sh` starts both servers in one go.

**4. Optional: turn on the LLM.** Get a free key from [build.nvidia.com](https://build.nvidia.com) and set `NVIDIA_API_KEY` before starting the backend. Without it, TaxLens stays in demo mode.

## Configuration

| Variable | What it does |
|---|---|
| `NVIDIA_API_KEY` | LLM key for written answers. Optional; demo mode without it. |
| `NVIDIA_MODEL` | Model id to use with that key. |
| `TAXLENS_KEY_SECRET` | 32+ random bytes (`openssl rand -base64 32`). Encrypts stored API keys. Set it in production. |
| `TAXLENS_OWNER_EMAILS` | Comma-separated owner accounts that can always sign in and manage users. |
| `TAXLENS_ORG_DOMAINS` | Comma-separated company email domains that admins may add. Empty means owners only. |
| `TAXLENS_CORS_ORIGINS` | Allowed browser origins in production. |
| `SMTP_USER`, `SMTP_APP_PASSWORD` | Mailbox that sends the two-step sign-in codes. |
| `TAXLENS_DEMO_PASSWORD` | Password sign-in for owner accounts when no SMTP is set up. |
| `TAXLENS_GUEST` | Set to `1` to let anyone start a 4-hour guest session that can ask questions but has no admin or developer tools. Guests share an hourly LLM budget, then get grounded answers only. |
| `TAXLENS_TRUSTED_PROXIES` | How many reverse proxies sit in front of the app (default `1`), so rate limits use the real client IP. |
| `TAXLENS_LOCAL`, `TAXLENS_DEV_AUTH` | Local development sign-in bypass. Never set these in production. |
| `TAXKB_DB` | Path to the knowledge base, if it isn't at `db/taxkb.db`. |

## Deploy

- **Your own server:** copy `web/deploy/.env.production.example` to `web/deploy/.env`, fill it in, put `taxkb.db` in `web/deploy/data/`, then run `docker compose up -d --build` from `web/deploy/`. Caddy handles HTTPS. See `web/DEPLOY.md`.
- **Hugging Face Space:** create a Docker Space from this repo. The front matter at the top of this file and the root `Dockerfile` are all the Space needs. Set the variables above as Space secrets. `web/deploy/deploy_sync.py` keeps a Space in step with git.

## Tests

From `web/backend`, with the virtual environment active:

```bash
python tests/test_trust.py    # trust and grounding rules, plain asserts
python eval/run_eval.py       # answers against the gold question set
python tests/test_guest.py    # guest mode: roles, rate limits, data cleanup
```

All three need `db/taxkb.db`. On Windows, set `PYTHONIOENCODING=utf-8` before `run_eval.py`, which prints Unicode check marks. The frontend builds with `npm run build` in `web/frontend`. CI runs the frontend build plus `test_trust.py` and `test_guest.py` on every push.

## How it works

1. **Ingest.** Scripts in `scripts/` pull OECD tax statistics, IRS treaty withholding tables, PwC territory summaries and primary-source pages, then `scripts/build_db.py` builds the SQLite knowledge base.
2. **Retrieve.** For each question the backend pulls matching rate facts and source passages from SQLite.
3. **Corroborate.** Each fact is grouped by independent source family; two or more agreeing publishers make it Verified, one makes it single-source.
4. **Answer.** In demo mode the answer is assembled deterministically from that evidence. With an LLM key the model writes the prose, and anything it says that the evidence doesn't support is stripped.

## Project layout

```
db/            SQLite knowledge base (from the release, not in git)
bin/taxkb      CLI: stats, settings, allow-list users
scripts/       ingestion scripts for the source datasets
web/backend/   FastAPI app: retrieval, corroboration, answers, auth
web/frontend/  React + TypeScript + Tailwind UI
web/deploy/    Docker, Caddy and Space deployment files
```

Sources and their provenance are listed in `SOURCES.md`; terminology is in `GLOSSARY.md`; the security review is in `web/SECURITY.md`.

## Contributing

Issues and pull requests are welcome. Before opening a PR, run the tests above and `npm run build` in `web/frontend`. New tax facts need a source: see `SOURCES.md` and `templates/source-capture.md`.

## License

MIT, see [LICENSE](LICENSE). If TaxLens helps you, a star on GitHub helps other people find it.
