# TaxLens V3 — Multi-Agent Team (concurrent specialist agents at RUNTIME)

Read BUILD_CONTRACT.md + _V2.md rules first (own only your files; extend don't rebuild; mock-safe;
no new deps — stdlib + existing; require_auth; fence untrusted input; parametrized SQL; keep gates
green: tsc, vite build, import app.main, test_trust 17/17, eval 30/30).
GOAL: make TaxLens answer with a TEAM of specialist AI agents that run CONCURRENTLY, so work is as
efficient as possible AND lean on the NVIDIA free tier (most specialists are DETERMINISTIC — no LLM;
only the Writer + Vision call the model). The team must be VISIBLE in the UI (the user asked to see
multiple agents working).

## PRINCIPLE: efficient + minimal NVIDIA intake
- Deterministic specialists (research/corroborate/treaty/scenario) do NOT call the LLM — they use the
  existing engines. Run them CONCURRENTLY (stdlib concurrent.futures.ThreadPoolExecutor). Each thread
  MUST open its OWN sqlite connection (db.connect()) — never share one across threads.
- At most 1–2 LLM calls per orchestration (Writer synthesis + Vision if an image is present). Keep
  evidence lean. Everything degrades to deterministic output with no key.

## Backend — `app/orchestrator.py` (NEW, owner: orchestrator-backend)
Reuse existing engines as specialists (read: corroborate.assess, retrieval.fts_search/structured_facts,
treaties/primary, scenario, digest, assistant.decode_image, llm.complete).
- Specialist registry. Each specialist = {name, role, kind:"deterministic"|"llm"}. Define runnable
  functions for: `research` (fts + structured_facts → evidence bundle), `corroboration`
  (corroborate.assess → verified claims + answer), `treaty` (treaty+primary lookup when a corridor is
  detected), `scenario` (scenario analysis when structuring/holding detected), `news` (digest relevant
  items when the goal is news-ish), `vision` (assistant.decode_image when image provided), `writer`
  (llm.complete to synthesize a final grounded answer from the specialists' outputs at the reading
  level; deterministic fallback = the corroboration answer).
- `route(goal, has_image) -> list[str]` — deterministic keyword router choosing which specialists are
  relevant (always include research + corroboration; add treaty/scenario/news/vision by keywords/image).
- `orchestrate(con, ctx, goal, image=None, level="pro", profile_ctx="") -> dict` returning:
  `{ goal, mode:"live|degraded|mock", agents:[{name, role, kind, status:"done|skipped|error", summary, ms}],
     answer:str, citations?:[{family,title,url}], corroboration?:{...} }`.
  Flow: route → run the chosen DETERMINISTIC specialists CONCURRENTLY (ThreadPoolExecutor, own conn per
  thread), time each (ms), collect summaries → then Writer composes `answer` from the pooled evidence/
  claims (1 llm.complete; None→deterministic corroboration answer, mode "degraded"/"mock"). Guard urls
  with retrieval.safe_url. NEVER raise — a failing specialist becomes status:"error" with a short summary
  and the team continues. mode = "live" iff the Writer LLM succeeded, "mock" iff no key, else "degraded".
- Keep it fast: cap evidence, cap Writer max_tokens ~900.

## Backend endpoint — `main.py` (owner: main-wire-3)
- `POST /api/orchestrate` (Depends(require_auth)): Pydantic body `{ goal:str max 2000, image?:str max 12_000_000, page?:str, level?:str }`. rate-limit 20/min/user. Resolve ctx via `_user_llm`; `pctx =
  profile.personalization_context(user["email"])`; `con = connect()`; return
  `orchestrator.orchestrate(con, ctx, goal, image, level or "pro", pctx)`; `finally: con.close(); keyctx.clear()`.
  Audit-log via auth.audit(user["email"], "orchestrate", goal[:200]). Keep existing endpoints intact.

## Frontend api.ts (owner: api-client-3, additive)
- Types: `TeamAgent{name:string;role:string;kind:"deterministic"|"llm";status:"done"|"skipped"|"error";summary:string;ms:number}`;
  `AgentTeamResult{goal:string;mode:"live"|"degraded"|"mock";agents:TeamAgent[];answer:string;citations?:{family:string;title:string;url:string}[];corroboration?:unknown}`.
- Fn: `orchestrate(body:{goal:string;image?:string;page?:string;level?:ReadingLevel}):Promise<AgentTeamResult>` → POST /api/orchestrate.

## Frontend — `components/agent/AgentTeam.tsx` (NEW, owner: agent-team-ui) + AgentConsole integration
- `export function AgentTeam({ result, loading }:{ result:AgentTeamResult|null; loading:boolean })` — renders
  the specialist roster: each agent as a row with an icon per kind (lucide: Search/ShieldCheck/ArrowLeftRight/
  Workflow/Newspaper/Image/PenLine), its role, a status pill (running spinner while loading, then done/
  skipped/error), the one-line `summary`, and its `ms`. Above: a mode chip + "N agents collaborated".
  Below: the synthesized `answer` in `.prose-tax` with citation chips. Token-styled, accessible, reduced-
  motion aware. Never throws.
- AgentConsole.tsx (owner: agent-team-ui may edit it): add an "Auto — agent team" mode (toggle/tab next to
  the existing propose→approve plan). In team mode: goal box → `api.orchestrate({goal, page})` → show
  `<AgentTeam/>` with the live team + final answer. Keep the Run-19 propose→approve flow intact as the
  other mode. (If editing AgentConsole risks conflict, instead export AgentTeam and let the console import
  it — but you own both here, so wire it directly.)

## Verify (Phase 3)
- Frontend tsc clean + build ok. Backend import ok; test_trust 17/17; eval 30/30.
- Smoke: `python -c "import app.orchestrator as o, app.db as d; r=o.orchestrate(d.connect(), None, 'compare US and Ireland corporate tax and the US-Ireland treaty'); print(r['mode'], [a['name'] for a in r['agents']], bool(r['answer']))"`
  → should list multiple agents (research, corroboration, treaty…) and a non-empty answer in mock mode.
