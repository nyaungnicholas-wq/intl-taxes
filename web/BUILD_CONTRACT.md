# TaxLens — "AI Everywhere" Build Contract

Every agent MUST read this file first and build EXACTLY to these names/signatures so
the parallel work converges. Repo: `intl-taxes/web` (backend = FastAPI stdlib-only,
frontend = Vite + React + TS + Tailwind + lucide-react). Owner = ORG tax professionals.

## Prime directives
- **Own only your assigned files.** Do NOT edit `App.tsx`, `lib/api.ts`, `main.py`,
  or `index.css` unless you are that file's named owner. Declare exports; the
  integrator wires them.
- **Mock-safe always.** No feature may crash when there is no LLM key. Every AI call
  degrades to a deterministic, useful fallback (mirror existing `gemini`/`corroborate`
  mock patterns). `mode` ∈ `"live" | "degraded" | "mock"` on every AI response.
- **No new dependencies.** Backend: stdlib + existing modules only (`urllib`, `sqlite3`).
  Frontend: existing deps only (React, lucide-react, Tailwind). No axios, no new npm pkgs.
- **Security:** every new endpoint depends on `require_auth`; admin/mutating tools use
  `require_role("admin")` enforced SERVER-SIDE (never trust the client). Fence untrusted
  evidence via the existing `llm._fenced_user` / gemini fencing. Guard every href with
  `isHttpUrl`. No `dangerouslySetInnerHTML`. Parametrized SQL only.
- **Gates that must stay green:** `tsc --noEmit`, backend imports, `tests/test_trust.py`,
  and `eval/run_eval.py` = 30/30 with 0 invariant violations.

---

## 1. NVIDIA provider  (owner: backend `app/llm.py`; frontend `SettingsPage.tsx`; `api.ts`)
NVIDIA's API is OpenAI-compatible. In `app/llm.py`:
- Add `"nvidia"` to `PROVIDERS`; `PROVIDER_LABELS["nvidia"] = "NVIDIA NIM"`.
- `SUGGESTED_MODELS["nvidia"] = ["meta/llama-3.3-70b-instruct", "meta/llama-3.1-70b-instruct", "deepseek-ai/deepseek-r1", "nvidia/llama-3.1-nemotron-70b-instruct"]`.
  (DEFAULT_MODEL derives from the first automatically.)
- **GOTCHA — model regex:** NVIDIA model IDs contain `/`. Change
  `_MODEL_RE = re.compile(r"[A-Za-z0-9._-]{3,80}")` → `re.compile(r"[A-Za-z0-9._/-]{3,80}")`.
  Slash is only ever placed in a JSON body `model` field (never a URL path) for
  openai/nvidia/anthropic, so this stays safe.
- Add `_call_nvidia(...)` = a copy of `_call_openai` but
  `url = "https://integrate.api.nvidia.com/v1/chat/completions"`. Add `"nvidia": _call_nvidia`
  to `_DISPATCH`.
- In `test_key`, add an `elif provider == "nvidia":` branch using the same OpenAI-shaped
  payload + `Authorization: Bearer <key>` against the NVIDIA chat-completions URL.
- `main.py` `_user_llm`: NVIDIA routes through the multi-provider dispatcher exactly like
  openai/anthropic (the existing `else` branch already handles any non-gemini provider —
  verify it does; if it hard-codes openai/anthropic, generalize it to "any provider in
  llm.PROVIDERS that isn't gemini").
- Frontend `SettingsPage.tsx`: render an NVIDIA provider card (key input labelled
  "nvapi-…", model dropdown from `models`, connect/disconnect/set-active) — reuse the
  existing provider-card rendering so it appears automatically if it maps `providers[]`;
  only add NVIDIA-specific help text ("Free key at build.nvidia.com").
- `api.ts`: `LlmProvider` union must include `"nvidia"`.

## 2. Readability  (owner CSS: `index.css` + `tailwind.config`; owner logic: `lib/reading.tsx` + `components/ReadingLevelToggle.tsx`)
Two layers: **visual typography** + a **Plain-English ⇄ Professional** reading level.

**Visual (index.css, additive — keep all existing tokens/vars):**
- Add a readable type scale. Bump body base to `17px`; prose/answer text `18px` / `line-height:1.7`.
- Add utilities: `.measure { max-width: 68ch }`, `.text-readable { line-height:1.7; letter-spacing:.003em }`,
  `.prose-tax` (applies measure + readable + comfortable paragraph spacing `> * + * { margin-top:.9em }`).
- Honor a document-level attribute `html[data-reading="plain"]` that nudges base up
  (`font-size:18px`, prose `19px`, line-height `1.75`) for the plain-English reading mode.
- Keep it token-based; do not hard-code colors outside the existing `--*` vars.

**Logic (`lib/reading.tsx`):**
- `type ReadingLevel = "plain" | "pro"`.
- `<ReadingProvider>` (mounted in App.tsx by the integrator) persists to
  `localStorage["tl-reading"]`, sets `document.documentElement.dataset.reading`, and exposes
  `useReading(): { level: ReadingLevel; setLevel(l): void; toggle(): void }`.
- `<ReadingLevelToggle/>` — a compact header control (Type/Sparkles lucide icons) calling `useReading`.
- The reading level is passed to backend AI calls as `level` (see §3/§5); "plain" ⇒ simpler,
  shorter sentences, jargon expanded; "pro" ⇒ current professional register.

## 3. Per-page AI assistant  (backend `app/assistant.py`; frontend `components/assistant/*`)
Docked page-aware Copilot **+** inline explain-on-click **+** floating launcher, on every page.

**Backend `app/assistant.py` (NEW) — register router in main.py:**
- `POST /api/assistant/explain` (`require_auth`). Body:
  `{ page: str, question?: str, selection?: str, context?: str, level?: "plain"|"pro" }`
  (`context` = a short summary of what's on screen, capped 4000 chars; `selection` = a
  term/figure the user clicked). Returns:
  `{ answer: str, mode: "live"|"degraded"|"mock", grounded: bool, citations?: [{family,title,url}], glossary?: [{term,definition}] }`.
- Behaviour: build EVIDENCE from the KB (`retrieval.fts_search`, `retrieval.structured_facts`,
  `glossary` terms relevant to `selection`/`context`/`page`) — grounded, DB-only. Call the
  user's BYOK LLM via `llm.complete(ctx, ASSISTANT_SYSTEM, question_or_selection, evidence, ...)`
  when available; else deterministic fallback: glossary definition for a known term, plus a
  concise page-help blurb from a static `PAGE_HELP` dict keyed by page id (ask/browse/compare/
  treaty/scenario/feed/sources/admin/dev). `ASSISTANT_SYSTEM` = plain, friendly, explains what
  the CURRENT PAGE shows and what a term/number means for a tax professional; respects `level`.
  Reuse fencing. Never invent figures.
- `GET /api/assistant/help?page=<id>` (`require_auth`) → `{ page, title, blurb, tips: [str] }`
  from the static `PAGE_HELP` (works with zero LLM — powers the dock's default state).

**Frontend `components/assistant/` (NEW):**
- `AssistantProvider.tsx` + `useAssistant.ts`:
  - `type PageContext = { page: string; title: string; summary?: string; data?: Record<string,unknown> }`.
  - `<AssistantProvider>` (mounted at root by App integrator) holds current `PageContext`,
    dock open state, message thread, and reading level (via `useReading`).
  - `usePageAssistant(ctx: PageContext): void` — a hook each page calls in `useEffect` to
    register what's on screen (stable-stringify deps).
  - `useAssistant(): { open, setOpen, pageContext, messages, ask(text): Promise<void>,
    explain(selection: string): Promise<void>, help, mode, loading }`.
- `CopilotDock.tsx` — collapsible right-side panel (present on every page). Shows page help +
  chat thread + input; calls `useAssistant().ask`. Uses token classes (`bg-surface`, `text-app`,
  `border-app`), lucide `Sparkles`/`X`/`SendHorizontal`. Renders answers with `.prose-tax`.
  Also export `AssistantLauncher.tsx` — a floating bottom-right button that toggles the dock
  (hidden while dock open). Both rendered globally by App integrator.
- `InlineExplain.tsx` — `<InlineExplain term="Permanent establishment">PE</InlineExplain>`
  wraps text with a dotted underline; on click opens a small popover that calls
  `useAssistant().explain(term)` and shows the result (loading → answer, with glossary def if
  present). Keyboard-accessible (button, aria-label). Non-blocking; closes on outside click/Esc.

## 4. Action agent — "do stuff"  (backend `app/agent.py`; frontend `components/agent/*`)
Propose → **you approve each step** → execute. Never auto-acts.

**Backend `app/agent.py` (NEW) — register router in main.py:**
- `POST /api/agent/plan` (`require_auth`). Body `{ goal: str, page?: str, context?: str }`.
  Returns `{ summary: str, mode, steps: [Step] }` where
  `Step = { id: str, tool: ToolName, label: str, args: object, writes: bool, requires_role?: "admin" }`.
  Planning uses the LLM when available (strict-JSON, whitelist tool names, coerce) else a
  deterministic keyword planner (e.g. goal mentions "compare"→compare step; "treaty"/"withholding"
  →treaty; "news"/"digest"→feed_digest; "memo"→memo; "add source"/"user"→admin_*). NEVER
  fabricate args the user didn't imply; leave unknown args for the UI to fill.
- `ToolName` ∈ `"ask" | "compare" | "treaty" | "scenario" | "feed_digest" | "memo" | "admin_add_source" | "admin_add_user" | "admin_set_model"`.
- `POST /api/agent/act` (`require_auth`). Body `{ tool: ToolName, args: object }`. Executes ONE
  approved step by dispatching to the REAL existing engines (import and call the same functions
  the existing endpoints use — `corroborate.assess`, compare logic, treaty logic, `scenario`,
  digest from §5, memo via gemini). Admin tools: enforce `require_role("admin")` on the route
  (add a second admin-gated dispatch or check `user["role"]`) — a non-admin `act` on an
  `admin_*` tool returns 403. Returns `{ tool, ok, result, error? }`. `writes:true` tools must be
  idempotent-safe and audit-logged (reuse `auth`/audit patterns if present).
- Deterministic engines mean `act` WORKS even with no LLM (real compare/treaty/scenario/digest);
  only the natural-language planning degrades to the keyword planner.

**Frontend `components/agent/AgentConsole.tsx` (NEW) + `AgentLauncher.tsx`:**
- A modal/drawer: goal input → `agentPlan` → renders each Step as a card (label, tool badge,
  args preview, "Approve & run" button; admin steps show a shield). On approve → `agentAct` →
  show result inline (reuse existing result renderers where cheap, else a compact summary).
  Steps run one at a time in order; user can skip. lucide `Workflow`/`Play`/`ShieldHalf`.
- `AgentLauncher` — entry point (button) placed in the header by the App integrator.

## 5. News digest  (backend `app/digest.py` + additive `app/feed.py`; frontend `pages/FeedPage.tsx`)
"Gather all the info + highlight the best": ranked highlights + executive brief + clusters + filters.

**Backend `app/digest.py` (NEW; may add read helpers to `feed.py` — ONLY this agent touches feed.py):**
- `GET /api/feed/digest?window=<7d|30d>&country=<ISO/name?>&topic=<slug?>` (`require_auth`).
  Returns `{ generated_at, mode, window, highlights: [Highlight], brief: str, clusters: [Cluster],
  filters: { countries: [str], topics: [str] } }`.
  - `Highlight = { item_id, title, url, source, published, score: number, why: str,
    entities: { countries: [str], topics: [str] } }` (top ~8, ranked).
  - `Cluster = { topic: str, summary: str, item_ids: [int], significance: "high"|"medium"|"low" }`.
- Ranking = deterministic heuristic score (recency + weighted keywords: pillar two / global
  minimum / treaty / withholding / rate change / court|ruling / BEPS / VAT + KB-country match)
  so it works with zero LLM. When LLM available, generate `why` one-liners + the executive
  `brief` + cluster summaries over the TOP items only (cost-bounded); else templated `why`/brief.
  `filters` = the distinct countries/topics detected across the window (drive the UI dropdowns).
  Guard every `url` with `safe_url`. Cache the digest briefly (reuse `qc`/settings pattern) so
  repeated loads don't re-score.

**Frontend `pages/FeedPage.tsx` (owner — overhaul, keep existing raw-feed list as one view):**
- Sections/tabs: **Highlights** (ranked cards: title, source, published, "why it matters" line,
  country/topic chips, link), **Brief** (executive prose in `.prose-tax`), **Clusters** (grouped,
  with significance badge), and **Filters** (country + topic dropdowns from `filters`, window
  toggle 7d/30d). A "Refresh digest" button calls `feedDigest` again. Keep the existing
  `POST /api/feed/refresh` behaviour. Register `usePageAssistant` for this page too.

## 6. `lib/api.ts` additions  (single owner: api-client)
Follow the existing `request()` style (`credentials:"include"`). Add types + functions:
- Types: `LlmProvider` (+"nvidia"), `ReadingLevel`, `PageContext`, `AssistantExplain`,
  `AssistantHelp`, `AgentStep`, `AgentPlan`, `AgentActResult`, `ToolName`,
  `FeedDigest`, `DigestHighlight`, `DigestCluster`.
- Functions: `assistantExplain(body): Promise<AssistantExplain>`,
  `assistantHelp(page): Promise<AssistantHelp>`,
  `agentPlan(goal, page?, context?): Promise<AgentPlan>`,
  `agentAct(tool, args): Promise<AgentActResult>`,
  `feedDigest(params): Promise<FeedDigest>`.

## 7. App shell wiring  (single owner: app-integrator — `App.tsx`)
- Wrap the app in `<ReadingProvider><AssistantProvider>…</AssistantProvider></ReadingProvider>`.
- Render `<CopilotDock/>`, `<AssistantLauncher/>` globally (present on every tab).
- Add `<ReadingLevelToggle/>` and the `<AgentLauncher/>` button to the header, next to
  ThemeToggle/ModePill.
- No page logic changes here beyond mounting.

## 8. Per-page integration  (Phase 3 — one agent per page file, disjoint)
Files: `AskPage.tsx, BrowsePage.tsx, ComparePage.tsx, TreatyPage.tsx, ScenarioPage.tsx,
SourcesPage.tsx, AdminPage.tsx, DevPage.tsx` (LoginPage.tsx = readability only). Each agent, in
its ONE file only:
1. Call `usePageAssistant({ page, title, summary, data })` describing what's on screen (for Ask:
   the current question/answer; Compare: selected countries; Treaty: the corridor; Scenario: inputs;
   Browse: the table/filters; etc.).
2. Wrap the page's key jargon terms & headline figures with `<InlineExplain term="…">`.
3. Apply readability classes (`.prose-tax`/`.measure`/`.text-readable`) to prose/answer regions;
   ensure body copy uses the new comfortable sizing.
Do not import or edit anything outside your page file + the assistant/reading modules from §2–3.

---

## Verification gates (Phase 5)
- Frontend: `cd frontend && npx tsc --noEmit` clean; `npm run build` succeeds.
- Backend: `cd backend && ./.venv/bin/python -c "import app.main"` OK;
  `./.venv/bin/python tests/test_trust.py` all pass; `./.venv/bin/python eval/run_eval.py` = 30/30.
- Security review of the 4 new endpoints (auth gating, role gating on admin tools, injection
  fencing, href guarding, SQL).
