# TaxLens — V2 Build Contract: Personalization · Guided Trust · Vision (image decode) · "Own brain"

Read BUILD_CONTRACT.md first (Run-19 rules still apply: own only your files; mock-safe; no new
deps; require_auth + admin gating; fence untrusted input; parametrized SQL; keep gates green:
tsc, vite build, `import app.main`, tests/test_trust.py 17/17, eval/run_eval.py 30/30).
This V2 EXTENDS the Run-19 AI layer (assistant.py, CopilotDock, llm.py NVIDIA, AssistantProvider…) —
extend, don't rebuild. **Audience = ORG tax pros who DON'T trust AI — every surface must earn trust
(grounded, cited, honest, in-their-control) and feel personalized to them by name/role.**

## PRIME DESIGN PRINCIPLE — MINIMIZE NVIDIA INTAKE (going public on the free tier, must actually work)
- Downscale/compress images CLIENT-SIDE before upload (max ~1024px longest edge, JPEG q≈0.7).
- Keep every LLM payload lean: personalization_context ≤ ~600 chars, evidence capped tight,
  concise system prompts. Never dump the whole KB. Vision default model is chosen for cost.

---

## 1. Vision / image decode  (backend: llm.py + assistant.py; frontend: ImageDropzone + CopilotDock)
NVIDIA is OpenAI-compatible and hosts multimodal models. In **llm.py** (owner: llm-vision):
- `VISION_MODEL = {"nvidia": "meta/llama-3.2-90b-vision-instruct", "openai": "gpt-4o", "anthropic": "claude-3-5-sonnet-latest"}`.
  (Also add these to SUGGESTED_MODELS["nvidia"] so users can pick a lean one, e.g. add
  "meta/llama-3.2-11b-vision-instruct" as the lighter option.)
- `supports_vision(provider) -> bool` (nvidia/openai/anthropic → True; else False).
- `vision_model(provider, model=None) -> str` — if `model` is already a vision id use it, else VISION_MODEL[provider].
- `complete_vision(ctx, system_prompt, query, image_data_url, evidence_text="", max_tokens=900) -> str|None`:
  - Validate `image_data_url` starts with `data:image/` and `;base64,`; enforce a byte cap
    (decode length ≤ ~8MB) — return None if invalid/oversized (never raise).
  - Build provider-appropriate multimodal payload. nvidia/openai: POST chat/completions with
    `messages=[{role:system,...},{role:user, content:[{type:"text", text:<fenced query+evidence>}, {type:"image_url", image_url:{url:image_data_url}}]}]`,
    `model = vision_model(provider, ctx.model)`. anthropic: user content with an `image` block
    (`{type:"image", source:{type:"base64", media_type, data}}`) + text. Reuse `_fenced_user`/defang
    for the text part. Return the text, or None on any HTTP/parse failure.
- Keep `_post_json` timeout generous (vision is slower) — you may pass a larger timeout locally.

In **assistant.py** (owner: assistant-vision-personalize) add:
- `VISION_SYSTEM` (str): "You help an ORG tax professional understand a SCREENSHOT/PHOTO they
  uploaded — often a tax form, notice, or a reference to a tax code/section. First identify what it
  shows (form name/number, the tax code or section, key figures/dates). Then explain what it means,
  in {plain|pro} language, and connect it to their sources where the EVIDENCE supports it. Be honest
  when the image is unclear or the topic isn't in their sources; never invent a code, figure, or law."
- `decode_image(ctx, image_data_url, question=None, page=None, level="pro", profile_ctx="") -> dict`
  returning `{decoded:str, answer:str, mode:"live|degraded|mock", grounded:bool, citations?:[{family,title,url}], glossary?:[{term,definition}], followups?:[str]}`.
  Flow: (a) if ctx supports vision, call `llm.complete_vision` to READ the image → `decoded`; then
  pull LEAN KB evidence (`retrieval.fts_search` on the identified code/topic) and produce a grounded
  `answer` (may be a second `llm.complete` or folded into the vision call) → mode "live"; None →
  "degraded". (b) No key / no vision → mode "mock": decoded = "Add an NVIDIA vision key (Settings) to
  auto-read images." answer = friendly guidance ("Tell me the form number or tax code you see — e.g.
  'Form 1042-S' or 'IRC §871' — and I'll pull it from your sources."), plus 2-3 `followups`.
  Guard citation urls with `retrieval.safe_url`. Weave `profile_ctx` into the prompt (personalized,
  but keep it short). Keep evidence lean per the prime principle.
- Also thread personalization through the existing `explain(...)` and add an optional
  `profile_ctx=""` param (default keeps Run-19 callers working); prepend a short personalization line
  to the system/user when present. Add `greeting(profile_ctx_or_name) -> str` for the dock empty state.

**Frontend** — `components/assistant/ImageDropzone.tsx` (NEW, owner: vision-dock):
- `export function ImageDropzone({ onImage }: { onImage:(dataUrl:string)=>void })`.
- Accept file picker + drag/drop + PASTE (clipboard image). On select: draw to a canvas, downscale to
  ≤1024px longest edge, export `canvas.toDataURL("image/jpeg", 0.7)` → call onImage. Show a thumbnail
  preview + a "Remove" control. Friendly, guided copy: "Confused by a form or a tax code? Drop or paste
  a screenshot — I'll read it and explain it." Fully keyboard accessible; never throws.
- CopilotDock.tsx (owner: vision-dock) integrates it: a prominent "Decode a screenshot" section that,
  on image, calls `api.assistantVision({ image, page })` and renders `decoded` + `answer` (.prose-tax)
  + `followups` as clickable chips (each runs `ask()`), with a mode chip. Also: personalized empty-
  state greeting (useProfile) and a collapsible "Why you can trust this" (trust points).

## 2. Personalization + "own brain" (memory)  (backend app/profile.py; frontend lib/profile.tsx)
**app/profile.py (NEW, owner: profile-brain)** — self-heal schema in main.py startup:
- Tables: `user_profile(email PK, display_name, role_title, jurisdictions TEXT/*json*/, reading_default,
  onboarded INTEGER DEFAULT 0, extras TEXT, created_at, updated_at)` and
  `user_memory(id INTEGER PK, email, kind, content, created_at)`.
- `ensure_schema()`; `get_profile(email)->dict` (sane defaults when absent: name from email local-part,
  role "", jurisdictions [], reading_default "pro", onboarded False); `update_profile(email, **fields)->dict`
  (whitelist fields; jurisdictions stored as JSON); `set_onboarded(email, val=True)`;
  `remember(email, kind, content)` (cap rows/user, e.g. keep last 50); `recall(email, limit=8)->list`;
  `personalization_context(email)->str` — a LEAN (≤600 chars) line: "Signed-in user: <name> (<role>).
  Focus jurisdictions: <...>. Prefers <plain|pro> explanations. Recent topics: <...>." (empty-safe);
  `greeting(email)->str`; `TRUST_POINTS: list[{title, body}]` (why a skeptic can trust TaxLens:
  grounded-only, clickable citations, corroboration/verified tiers, says "not in your sources" instead
  of guessing, honest LLM-state, not tax advice, you approve agent actions).
- SQL parametrized; never store secrets here.

**frontend lib/profile.tsx (NEW, owner: profile-ui)**:
- `export function ProfileProvider({children})` — fetches `getProfile()` on mount; exposes
  `useProfile(): { profile: Profile|null; loading; refresh(); update(patch)=>Promise; greeting: string }`.
  When the user hasn't explicitly set a reading level this session, apply `profile.reading_default`
  via the reading context. Resilient to API errors.

## 3. Guided trust onboarding  (frontend components/onboarding/*; backend endpoints)
**components/onboarding/OnboardingTour.tsx (NEW, owner: onboarding-ui)**:
- `export function OnboardingTour()` — shows automatically when `useProfile().profile?.onboarded === false`
  (and a header/menu affordance can reopen it; export also `useOnboarding()` open-state if convenient).
- Personalized: greet by name/role. 3–5 short steps: (1) Welcome + "Why you can trust TaxLens" (render
  `trust_points` from getOnboarding) written to convince an AI-skeptic; (2) a quick profile form
  (display name, role, jurisdictions multi-select of common ones, plain/pro) → `updateProfile`;
  (3) "Ask anything — every answer is grounded + cited"; (4) "Confused by a form or code? Upload a
  screenshot" (points at the dock's image decode); (5) Finish → `completeOnboarding()`. Skippable
  ("Skip for now"), never blocks, accessible, token-styled, respects reduced motion.

## 4. main.py endpoints  (owner: main-wire-2) + api.ts  (owner: api-client-2)
Backend (require_auth; reuse `_user_llm` + `keyctx.clear()`; import `profile`):
- `POST /api/assistant/vision` body `{image:str, question?:str, page?:str, level?:str}` — Pydantic:
  image max_length ~12_000_000, question max 2000. rate-limit 10/min/user. Resolve ctx; build
  `pctx = profile.personalization_context(user.email)`; call `assistant.decode_image(ctx, image, question,
  page, level or "pro", pctx)`; `profile.remember(user.email,"image", (question or "screenshot")[:120])`.
- `GET /api/profile` → profile.get_profile(email); `POST /api/profile` body `{display_name?,role_title?,jurisdictions?,reading_default?}` → update_profile.
- `GET /api/onboarding` → `{onboarded, steps, trust_points: profile.TRUST_POINTS, greeting: profile.greeting(email)}`;
  `POST /api/onboarding/complete` → set_onboarded(email, True).
- Startup: `profile.ensure_schema()`.
Frontend api.ts (additive):
- Types: `Profile{email;display_name;role_title;jurisdictions:string[];reading_default:ReadingLevel;onboarded:boolean}`;
  `TrustPoint{title;body}`; `OnboardingState{onboarded:boolean;steps:{id:string;title:string;body:string}[];trust_points:TrustPoint[];greeting:string}`;
  `VisionResult{decoded:string;answer:string;mode:"live"|"degraded"|"mock";grounded:boolean;citations?:{family:string;title:string;url:string}[];glossary?:{term:string;definition:string}[];followups?:string[]}`.
- Fns: `getProfile():Promise<Profile>`; `updateProfile(patch:Partial<Profile>):Promise<Profile>`;
  `getOnboarding():Promise<OnboardingState>`; `completeOnboarding():Promise<void>`;
  `assistantVision(body:{image:string;question?:string;page?:string;level?:ReadingLevel}):Promise<VisionResult>`.

## 5. App wiring  (owner: app-integrator-2 — App.tsx)
- Wrap authed shell: `<ReadingProvider><ProfileProvider><AssistantProvider>…</AssistantProvider></ProfileProvider></ReadingProvider>`
  (ProfileProvider ABOVE AssistantProvider so the dock/assistant can read profile).
- Render `<OnboardingTour/>` once in the authed shell (auto-shows on first run).
- Add a personalized greeting affordance in the header (name/role from useProfile) — small, tasteful.
- Do not disturb Run-19 mounts (CopilotDock/AssistantLauncher/AgentLauncher/ReadingLevelToggle).

## Verify (Phase 3)
- Frontend: `npx tsc --noEmit` clean; `npm run build` ok.
- Backend: `import app.main` ok; test_trust 17/17; eval 30/30; smoke:
  `python -c "import app.profile as p,app.assistant as a,app.llm as l; print(p.get_profile('x@y.com')['reading_default']); print(a.decode_image(None,'data:image/png;base64,xx')['mode']); print(l.supports_vision('nvidia'), l.VISION_MODEL['nvidia'])"`.
- Security review of /api/assistant/vision: auth, rate limit, image data-URI validation + size cap,
  no SSRF (only data: URIs accepted — never fetch remote URLs), fencing, key never logged.
