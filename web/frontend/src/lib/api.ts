// -----------------------------------------------------------------------------
// TaxLens typed API client.
// Shapes mirror /Users/natalienyaung/claude code/intl-taxes/web/CONTRACT.md exactly.
// All requests go through the Vite proxy: "/api/..." -> http://127.0.0.1:8077
// -----------------------------------------------------------------------------

export type ClaimStatus = "verified" | "single_source" | "unverified";

/** A single cited figure: source, where it was found, and the value. */
export interface Citation {
  source: string;
  source_slug: string;
  locator: string;
  url: string;
  snippet: string;
  value: string;
}

/**
 * Double-check (QC) verdict attached to a claim. `status` is "ok" when the fact
 * passes all checks, or "caution" when something needs attention (out-of-range
 * value, cross-source disagreement, stale year, or an LLM source-mismatch).
 * Per product decision, cautioned facts are still shown — just flagged.
 */
export interface FactQc {
  status: "ok" | "caution";
  level?: "warn" | "error";
  flags?: string[];
  note?: string;
}

/** A structured, corroborated fact — the hero of the UI. */
export interface Claim {
  text: string;
  fact_key: string;
  status: ClaimStatus;
  source_families: string[];
  citations: Citation[];
  /** Double-check verdict; present on /api/ask claims. */
  qc?: FactQc | null;
  /**
   * True only if a PRIMARY tax-law authority (statute / official guidance / treaty
   * text) backs this fact. None are ingested yet, so this is currently always false
   * — which is why the UI says "Corroborated", never "Verified".
   */
  primary_backed?: boolean;
}

/** A supporting full-text snippet (independent families only). */
export interface Passage {
  source: string;
  source_slug: string;
  page_id: number;
  country: string;
  section: string;
  title: string;
  url: string;
  snippet: string;
}

/** Optional revenue / macro statistic for context. */
export interface MacroContext {
  family: string;
  source_slug: string;
  indicator: string;
  value: number;
  year: number;
  country: string;
}

/** Corroboration summary for the answer. */
export interface Corroboration {
  verified_claims: number;
  total_claims: number;
  families_used: string[];
  family_count: number;
  /** True only if a PRIMARY tax-law authority backs a claim (none ingested yet). */
  primary_backed?: boolean;
}

/**
 * A grounded, deterministic worked numeric example illustrating a headline rate
 * (e.g. "€1,000,000 of profit → €125,000 of CIT at 12.5%"). Computed from a
 * corroborated claim — never invented — so the math is always traceable to the
 * cited families. Present on /api/ask, /api/explain, and /api/treaty when a
 * usable rate exists; otherwise null.
 */
export interface WorkedExample {
  fact_key: string; // e.g. "CIT", "WHT_dividends"
  label: string; // human label, e.g. "Corporate income tax"
  rate: number; // percent, e.g. 12.5
  base: number; // illustrative base amount, e.g. 1000000
  amount: number; // computed tax / withholding, e.g. 125000
  currency: string; // ISO-ish currency hint, e.g. "EUR", "USD", "GBP"
  families: string[]; // corroborating families behind the rate
  status: ClaimStatus; // verification status of the underlying rate
  narrative: string; // one-sentence plain-English explanation incl. the math
}

/**
 * A specific international-tax filing form (e.g. US Form 5471, UK CT600) or a
 * granular tax rule/concept (e.g. CFC, Pillar Two, transfer pricing). Curated
 * reference data — each row carries its issuing `authority` and an `official_url`.
 * This is NOT part of the 2+-family corroboration model; render it as reference,
 * never with a "Verified" badge.
 */
export interface FormRule {
  iso: string | null; // ISO-2 jurisdiction, or null for multilateral (e.g. OECD)
  jurisdiction: string; // display name, e.g. "United States", "OECD (multilateral)"
  kind: "form" | "concept"; // a filing document, or a rule/concept
  code: string; // form number ("5471") or short concept key ("CFC")
  name: string; // full name
  category: string; // topic: corporate | withholding | transfer-pricing | anti-avoidance | individual | reporting | treaty | pillar-two | vat | cgt
  purpose: string; // what it is for
  applies_to: string; // who files / who it applies to
  deadline: string; // filing deadline (forms) or ""
  thresholds: string; // thresholds / conditions (concepts) or ""
  authority: string; // issuing body, e.g. "IRS", "HMRC", "OECD"
  official_url: string; // official source link
  fact_keys: string[]; // e.g. ["CIT","WHT_dividends"] — for contextual matching
  notes: string;
}

/** GET /api/forms — curated forms & rules for one jurisdiction. */
export interface FormsResponse {
  jurisdiction: string;
  iso: string;
  items: FormRule[];
}

// -----------------------------------------------------------------------------
// Bring-your-own-key (BYOK) — each user supplies their own LLM API key.
// Keys are stored server-side, ENCRYPTED at rest, and only ever returned masked.
// -----------------------------------------------------------------------------

export type LlmProvider = "gemini" | "openai" | "anthropic" | "nvidia";

/** One provider's key status for the current user (never the raw key). */
export interface ProviderKeyInfo {
  provider: LlmProvider;
  label: string; // display name, e.g. "Google Gemini"
  connected: boolean; // a key is stored for this provider
  key_hint: string; // last 4 chars, e.g. "a1b9" ("" when not connected)
  model: string | null; // the model chosen for this provider
  models: string[]; // suggested model ids for the picker
}

/** GET /api/keys — the current user's BYOK status. */
export interface KeysResponse {
  providers: ProviderKeyInfo[]; // one entry per supported provider
  active: LlmProvider | null; // provider used for this user's AI requests (null = none → grounded/mock)
}

/** POST /api/keys result. */
export interface SaveKeyResponse {
  ok: boolean;
  provider: LlmProvider;
  key_hint: string;
  model: string | null;
  validated: boolean; // the test call succeeded
  rate_limited?: boolean; // key is authentic but currently quota-limited
  message?: string;
  active: LlmProvider | null;
}

/**
 * The 8 editorial section kinds a Professional-Reasoning Memo may contain.
 * Any section returned with a kind outside this set is dropped by the UI.
 */
export type MemoSectionKind =
  | "facts"
  | "applicable_law"
  | "treaty_analysis"
  | "exceptions"
  | "risks"
  | "alternatives"
  | "recommendation"
  | "sources";

/** Per-section / overall confidence. Anything else is coerced to "low". */
export type MemoConfidence = "high" | "medium" | "low";

/** One editorial section of a memo. `body` may carry inline `[Family]` tags. */
export interface MemoSection {
  kind: MemoSectionKind;
  heading: string;
  body: string;
  confidence: MemoConfidence;
  /** Families backing this section — a SUBSET of corroboration.families_used. */
  source_families: string[];
}

/**
 * A Professional-Reasoning Memo: a structured, cited editorial layer over the
 * flat `answer`. `confidence_overall` is DERIVED DETERMINISTICALLY by the
 * backend from the verified/total corroboration ratio (never from the LLM).
 * Null whenever the memo can't be trusted (mock mode, parse/HTTP failure,
 * not_found, or every section empty) — the UI then falls back to `answer`.
 */
export interface Memo {
  summary: string;
  confidence_overall: MemoConfidence;
  sections: MemoSection[];
}

/** Full response from POST /api/ask. */
export interface AskResponse {
  query: string;
  mode: "live" | "mock";
  /**
   * True when the LLM was configured and ATTEMPTED but failed (e.g. quota 429), so a
   * deterministic fallback was served. The UI must surface "LLM DOWN — deterministic
   * fallback" rather than implying a live answer.
   */
  degraded?: boolean;
  country: string | null;
  answer: string;
  not_found: boolean;
  claims: Claim[];
  passages: Passage[];
  macro_context: MacroContext[];
  corroboration: Corroboration;
  /** A grounded worked numeric example for the headline rate, or null. */
  worked_example?: WorkedExample | null;
  /** Curated forms & rules relevant to this question (reference data). */
  relevant_forms?: FormRule[];
  /** Optional AI one-liner on which forms/rules matter here (grounded in relevant_forms). */
  forms_note?: string | null;
  /**
   * Optional Professional-Reasoning Memo — a structured, cited editorial layer
   * over `answer`. Null in mock mode / on failure / when not_found / when every
   * section is empty; the UI falls back to the flat `answer` in those cases.
   */
  memo?: Memo | null;
  /** The thread this answer was saved to (set on every /api/ask response). */
  conversation_id?: number;
}

/**
 * Response from POST /api/explain. Identical shape to {@link AskResponse} — the
 * `answer` field carries a plain-English "how this tax works" explanation plus a
 * worked numeric example, fully cited (with inline `[Family]` tags and newlines).
 */
export type ExplainResponse = AskResponse;

/** One row from GET /api/glossary — a tax term, its aliases, and a definition. */
export interface GlossaryTerm {
  term: string;
  aliases: string[];
  definition: string;
}

/** One row from GET /api/sources. */
export interface SourceInfo {
  slug: string;
  name: string;
  url: string;
  access_model: string;
  /** Publisher family; null for sources not yet mapped to one. */
  family: string | null;
  pages: number;
  stat_rows: number;
}

/**
 * One detected change from the law-change watcher (GET /api/sources/updates).
 * `detected_at` is an ISO timestamp; `country_iso`/`authority` may be null when
 * the watcher could not attribute the change.
 */
export interface SourceUpdate {
  url: string;
  country_iso: string | null;
  authority: string | null;
  detected_at: string;
  note: string;
}

/** GET /api/sources/updates — watcher status plus recent detected changes. */
export interface SourceWatch {
  watched: number;
  last_checked: string | null;
  updates: SourceUpdate[];
}

/** One row from GET /api/rates. */
export interface Rate {
  country: string;
  iso: string;
  tax_type: string;
  note: string;
  rate_pct: number;
  tax_year: number;
  source_slug: string;
}

/** One row from GET /api/stats. */
export interface Stat {
  source_slug: string;
  indicator: string;
  country: string;
  iso: string;
  year: number;
  value: number;
  unit: string;
}

/** GET /api/health. */
export interface Health {
  ok: boolean;
  /** Real LLM state: 'live' = a probe succeeded; 'degraded' = key present but failing
   *  (e.g. quota 429); 'mock' = no key configured. */
  mode: "live" | "degraded" | "mock";
  pages: number;
  stat_rows: number;
  /** True when TAXLENS_DEMO_PASSWORD is set on the backend → the /auth/demo
   *  password login is available. Absent/false → demo sign-in is disabled. */
  demo?: boolean;
  /** True when TAXLENS_GUEST is set: anyone can start an ask-only guest session. */
  guest?: boolean;
}

/**
 * A heuristic credibility grade for a feed item's PUBLISHER (not the story).
 * `score` is 0–100; `tier` is a machine key (e.g. "official", "newswire",
 * "social"); `label`/`blurb` are display strings. Triage aid, not an endorsement.
 */
export interface SourceCredibility {
  tier: string;
  score: number;
  label: string;
  blurb: string;
}

/**
 * One item in the live international-tax news feed (GET /api/feed).
 * `source` is a human label like "Google News · Reuters", "Reddit · r/tax",
 * or "Tax Foundation". `published_ts` is a unix epoch (seconds) for sorting.
 */
export interface FeedItem {
  source: string;
  title: string;
  url: string;
  summary: string;
  published: string;
  published_ts: number;
  topic: string;
  /** Optional article thumbnail (og:image); may be absent — fall back to a favicon. */
  image_url?: string | null;
  /** Per-publisher credibility grade (added by the backend on read). */
  credibility?: SourceCredibility | null;
}

/** GET /api/feed — the current feed snapshot plus its last-refresh marker. */
export interface FeedResponse {
  items: FeedItem[];
  count: number;
  last_refresh: string;
}

/** POST /api/feed/refresh — re-pull sources and report what changed. */
export interface FeedRefreshResponse {
  added: number;
  count: number;
  last_refresh: string;
}

/**
 * One ranked highlight in the news digest (GET /api/feed/digest). `score` is a
 * deterministic heuristic (recency + weighted keywords + KB-country match); `why`
 * is a one-line "why it matters" (LLM-generated when a key is set, else templated).
 * `entities` are the countries/topics detected in the item.
 */
export interface DigestHighlight {
  item_id: number;
  title: string;
  url: string;
  source: string;
  published: string;
  score: number;
  why: string;
  entities: { countries: string[]; topics: string[] };
}

/**
 * A thematic cluster of related feed items in the digest. `significance` is a
 * deterministic tier; `summary` is templated or LLM-polished over the members.
 */
export interface DigestCluster {
  topic: string;
  summary: string;
  item_ids: number[];
  significance: "high" | "medium" | "low";
}

/**
 * The "gather everything + highlight the best" news digest of the current feed
 * (GET /api/feed/digest). Ranked `highlights`, an executive `brief`, thematic
 * `clusters`, and the distinct `filters` (countries/topics) detected across the
 * window. `mode` is "live" when a BYOK key is set (synthesized `why`/`brief`/
 * cluster summaries), "degraded" when a key was tried but failed, else "mock"
 * (fully deterministic heuristic). Works with zero LLM.
 */
export interface FeedDigest {
  generated_at: string;
  mode: string;
  window: string;
  highlights: DigestHighlight[];
  brief: string;
  clusters: DigestCluster[];
  filters: { countries: string[]; topics: string[] };
}

/** GET /api/page/{id}. */
export interface PageDoc {
  id: number;
  source_slug: string;
  country: string;
  section: string;
  url: string;
  title: string;
  fetched: string;
  markdown: string;
}

// -----------------------------------------------------------------------------
// Auth types
// -----------------------------------------------------------------------------

export type UserRole = "admin" | "dev" | "guest";

/** Authenticated user (from /api/auth/login and /api/auth/me). */
export interface AuthUser {
  email: string;
  role: UserRole;
}

/**
 * Response from POST /api/auth/request-code.
 * `sent` is always true (anti-enumeration — even non-allowlisted emails get it).
 * In dev mode (no real email provider configured) the code is echoed back so we
 * can complete the flow without a mailbox.
 */
export interface RequestCodeResponse {
  sent: boolean;
  dev_mode?: boolean;
  dev_code?: string;
}

/** Response from POST /api/auth/verify (the second 2FA step). The session token is
 *  delivered ONLY as an httpOnly cookie (Set-Cookie), never in this body. */
export interface VerifyCodeResponse {
  email: string;
  role: UserRole;
}

/**
 * Thrown on any 401 (token missing / expired / invalid). The app catches this
 * to drop back to the login screen. Distinct type so callers can branch on it.
 */
export class AuthError extends Error {
  status: number;
  constructor(message = "Unauthorized", status = 401) {
    super(message);
    this.name = "AuthError";
    this.status = status;
  }
}

/**
 * Thrown when the backend rejects a verification code (403 from
 * POST /api/auth/verify) — the code is wrong or has expired. Carries the
 * server-supplied detail so the UI can show a precise message.
 */
export class AccessDeniedError extends Error {
  status: number;
  detail: string;
  constructor(detail: string) {
    super(detail);
    this.name = "AccessDeniedError";
    this.status = 403;
    this.detail = detail;
  }
}

/**
 * Thrown on a 429 from the auth endpoints — either too many code requests
 * (request-code) or too many verify attempts / a temporary lock (verify).
 * The UI uses this to prompt the user to wait or resend a fresh code.
 */
export class RateLimitError extends Error {
  status: number;
  detail: string;
  constructor(detail: string) {
    super(detail);
    this.name = "RateLimitError";
    this.status = 429;
    this.detail = detail;
  }
}

// -----------------------------------------------------------------------------
// Token store (localStorage)
// -----------------------------------------------------------------------------

const TOKEN_KEY = "taxlens-token";

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/* setToken() was intentionally removed: the session lives in an httpOnly cookie, so
   nothing should ever write the raw token into JS-readable localStorage (that would
   re-open the XSS-exfiltration vector). getToken() remains only as a Bearer-header
   fallback for non-browser API clients that set the token out-of-band. */

export function clearToken(): void {
  try {
    localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* ignore */
  }
}

// -----------------------------------------------------------------------------
// Low-level fetch helpers
// -----------------------------------------------------------------------------

const BASE = "/api";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  // Attach the bearer token to EVERY /api request when present.
  const token = getToken();
  const authHeader: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      ...init,
      credentials: "include",   // send the httpOnly session cookie
      headers: {
        Accept: "application/json",
        ...authHeader,
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting ${path}: ${msg}`);
  }

  // Any 401 → clear the (now invalid) token and throw a typed AuthError so the
  // app can fall back to the login screen.
  if (res.status === 401) {
    clearToken();
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? body.slice(0, 300) : "";
    } catch {
      /* ignore */
    }
    throw new AuthError(detail || "Session expired — please sign in again.");
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? ` — ${body.slice(0, 300)}` : "";
    } catch {
      /* ignore body read failures */
    }
    throw new Error(`Request to ${path} failed (${res.status} ${res.statusText})${detail}`);
  }

  try {
    return (await res.json()) as T;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from ${path}: ${msg}`);
  }
}

function qs(params: Record<string, string | number | undefined | null>): string {
  const parts = Object.entries(params)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  return parts.length ? `?${parts.join("&")}` : "";
}

// -----------------------------------------------------------------------------
// Public API
// -----------------------------------------------------------------------------

/**
 * Ask a grounded tax question. Pass `conversationId` to continue an existing
 * thread (the backend feeds prior turns to retrieval + the model so follow-ups
 * resolve in context). Omit it to start a new conversation — the response's
 * `conversation_id` identifies the thread that was created.
 */
export function ask(query: string, conversationId?: number): Promise<AskResponse> {
  return request<AskResponse>("/ask", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(
      conversationId != null ? { query, conversation_id: conversationId } : { query },
    ),
  });
}

/**
 * Get a plain-English "how this tax works" explanation + a worked numeric
 * example for a query. Same response shape as {@link ask} — the prose lives in
 * `answer`, fully cited.
 */
export function explain(query: string): Promise<ExplainResponse> {
  return request<ExplainResponse>("/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
}

// The glossary is small and static for the session, so fetch it at most once and
// share the in-flight promise across concurrent callers.
let _glossaryCache: Promise<GlossaryTerm[]> | null = null;

/**
 * Fetch the tax glossary (term + aliases + definition). Cached in a module
 * variable so it loads only once per session. On failure the cache is cleared
 * so a later call can retry.
 */
export function getGlossary(): Promise<GlossaryTerm[]> {
  if (!_glossaryCache) {
    _glossaryCache = request<GlossaryTerm[]>("/glossary").catch((err) => {
      _glossaryCache = null; // allow a retry on the next call
      throw err;
    });
  }
  return _glossaryCache;
}

/** Service health + mode (live/mock). */
export function getHealth(): Promise<Health> {
  return request<Health>("/health");
}

/** Catalog of knowledge-base sources. */
export function getSources(): Promise<SourceInfo[]> {
  return request<SourceInfo[]>("/sources");
}

/** Law-change watch: watcher status + recently detected source updates. */
export function getSourceUpdates(): Promise<SourceWatch> {
  return request<SourceWatch>("/sources/updates");
}

/** Tax rates, optionally filtered by country (ISO or name). */
export function getRates(country?: string): Promise<Rate[]> {
  return request<Rate[]>(`/rates${qs({ country })}`);
}

/** Macro / revenue statistics. */
export interface StatsParams {
  indicator?: string;
  country?: string;
  limit?: number;
}

export function getStats(params: StatsParams = {}): Promise<Stat[]> {
  return request<Stat[]>(`/stats${qs({ ...params })}`);
}

/** Fetch a single source page document by id. */
export function getPage(id: number | string): Promise<PageDoc> {
  return request<PageDoc>(`/page/${encodeURIComponent(String(id))}`);
}

/**
 * Curated international-tax forms & rules for a jurisdiction (ISO-2 or name).
 * Optionally filter by `category` (e.g. "anti-avoidance") or `kind` ("form" | "concept").
 */
export function getForms(
  country: string,
  opts: { category?: string; kind?: "form" | "concept" } = {},
): Promise<FormsResponse> {
  return request<FormsResponse>(`/forms${qs({ country, category: opts.category, kind: opts.kind })}`);
}

// -----------------------------------------------------------------------------
// Explore — headline-rate matrix (client-side aggregate of GET /api/rates)
// -----------------------------------------------------------------------------

/**
 * ISO-2 jurisdictions the US has an income-tax treaty with. Sourced from the KB's
 * `irs_treaty_wht` table (IRS treaty-rate tables) — the same primary authority
 * the Treaty tab cites. Kept as a static set so the Explore matrix can flag the
 * US-treaty column from the single /rates call without a per-corridor lookup.
 */
const US_TREATY_PARTNERS: ReadonlySet<string> = new Set([
  "AT", "AU", "BB", "BD", "BE", "BG", "CH", "CL", "CY", "CZ", "DE", "DK", "EE",
  "EG", "ES", "FI", "FR", "GB", "ID", "IE", "IN", "IS", "IT", "JM", "JP", "KR",
  "KZ", "LT", "LU", "LV", "MA", "MT", "MX", "NL", "NO", "NZ", "PH", "PL", "PT",
  "RO", "SE", "SI", "SK", "TH", "TN", "TR", "UA", "VE", "ZA",
]);

/**
 * One jurisdiction's headline rates, flattened from its per-`tax_type` /rates
 * rows into a single row for the Explore matrix. Each rate is the numeric
 * percentage, or `null` when the dataset has no figure on file (e.g. VAT "NA"
 * for the US). `us_treaty` reflects {@link US_TREATY_PARTNERS}.
 */
export interface ExploreRow {
  iso: string;
  country: string;
  cit: number | null;
  vat: number | null;
  pit_top: number | null;
  wht_dividends: number | null;
  wht_interest: number | null;
  wht_royalties: number | null;
  us_treaty: boolean;
  tax_year: number | null;
}

/** rate_pct / tax_year arrive as strings ("12.5", "NA", ""); coerce to a finite number or null. */
function _numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v));
  return Number.isFinite(n) ? n : null;
}

/**
 * Every jurisdiction's headline rates, one row each, for the Explore matrix.
 * Built from a single {@link getRates} call (all countries) by grouping the
 * per-tax-type rows on ISO — so it works identically in live and mock mode.
 * Sorted by country name.
 */
export async function getExplore(): Promise<ExploreRow[]> {
  const rates = await getRates();
  const byIso = new Map<
    string,
    { country: string; year: number | null; vals: Record<string, number | null> }
  >();
  for (const r of rates) {
    let e = byIso.get(r.iso);
    if (!e) {
      e = { country: r.country, year: null, vals: {} };
      byIso.set(r.iso, e);
    }
    e.vals[r.tax_type] = _numOrNull(r.rate_pct);
    const y = _numOrNull(r.tax_year);
    if (y !== null) e.year = e.year === null ? y : Math.max(e.year, y);
  }
  const rows: ExploreRow[] = [...byIso.entries()].map(([iso, e]) => ({
    iso,
    country: e.country,
    cit: e.vals.CIT ?? null,
    vat: e.vals.VAT_GST ?? null,
    pit_top: e.vals.PIT_top ?? null,
    wht_dividends: e.vals.WHT_dividends ?? null,
    wht_interest: e.vals.WHT_interest ?? null,
    wht_royalties: e.vals.WHT_royalties ?? null,
    us_treaty: US_TREATY_PARTNERS.has(iso),
    tax_year: e.year,
  }));
  rows.sort((a, b) => a.country.localeCompare(b.country));
  return rows;
}

// -----------------------------------------------------------------------------
// BYOK key management (the current user's own LLM keys)
// -----------------------------------------------------------------------------

/** The current user's provider key status + which provider is active. */
export function getKeys(): Promise<KeysResponse> {
  return request<KeysResponse>("/keys");
}

/**
 * Add or replace the current user's key for a provider. The backend validates it
 * with a tiny test call before storing it (encrypted). Optionally set the model.
 * Throws on an invalid key (400 with the server's message).
 */
export function saveKey(
  provider: LlmProvider,
  key: string,
  model?: string,
): Promise<SaveKeyResponse> {
  return request<SaveKeyResponse>("/keys", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(model ? { provider, key, model } : { provider, key }),
  });
}

/** Remove the current user's key for a provider. */
export function deleteKey(provider: LlmProvider): Promise<{ ok: boolean; active: LlmProvider | null }> {
  return request<{ ok: boolean; active: LlmProvider | null }>(
    `/keys/${encodeURIComponent(provider)}`,
    { method: "DELETE" },
  );
}

/** Choose which connected provider is used for this user's AI requests. */
export function setActiveProvider(provider: LlmProvider): Promise<{ ok: boolean; active: LlmProvider }> {
  return request<{ ok: boolean; active: LlmProvider }>("/keys/active", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider }),
  });
}

/**
 * Fetch the live international-tax news feed. Pass `source` to filter to a
 * substring of the item's source label (e.g. "Reddit", "Google News",
 * "Tax Foundation"); omit it for everything. `limit` caps the item count.
 */
export function getFeed(source?: string, limit?: number): Promise<FeedResponse> {
  return request<FeedResponse>(`/feed${qs({ source, limit })}`);
}

/**
 * Trigger a server-side refresh of the news feed (re-pulls all sources).
 * Returns how many new items were added plus the new total + last-refresh time.
 */
export function refreshFeed(): Promise<FeedRefreshResponse> {
  return request<FeedRefreshResponse>("/feed/refresh", { method: "POST" });
}

/**
 * Fetch the ranked news digest (highlights + executive brief + clusters +
 * filters). Optional `window` ("7d" | "30d"), `country` (ISO/name), and `topic`
 * (slug) narrow the window. Deterministic and useful even with no LLM key.
 */
export function feedDigest(params: {
  window?: string;
  country?: string;
  topic?: string;
} = {}): Promise<FeedDigest> {
  return request<FeedDigest>(`/feed/digest${qs({ ...params })}`);
}

/**
 * Fetch the news digest with no filters (cached-or-generate). Thin wrapper over
 * {@link feedDigest} retained for existing callers.
 */
export function getFeedDigest(): Promise<FeedDigest> {
  return request<FeedDigest>("/feed/digest");
}

/** Force the feed digest to regenerate from the latest items. */
export function refreshFeedDigest(): Promise<FeedDigest> {
  return request<FeedDigest>("/feed/digest", { method: "POST" });
}

// -----------------------------------------------------------------------------
// Auth API
// -----------------------------------------------------------------------------

/** Best-effort extraction of a server `detail` string from an error response. */
async function readDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = (await res.json()) as { detail?: string };
    if (body && typeof body.detail === "string" && body.detail.trim()) {
      return body.detail;
    }
  } catch {
    /* fall through to fallback */
  }
  return fallback;
}

/**
 * Step 1 of the two-step (2FA) sign-in: request a verification code by email.
 *
 * Always resolves with `{ sent: true }` for any well-formed request — even for
 * emails that aren't on the company access list — so the response can't be used to
 * enumerate valid accounts. In dev mode (no email provider configured) the
 * response also carries `dev_code` so the flow can be completed without a real
 * mailbox.
 *
 * Throws RateLimitError on 429 (too many code requests in a short window).
 */
export async function authRequestCode(email: string): Promise<RequestCodeResponse> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/auth/request-code`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting /auth/request-code: ${msg}`);
  }

  if (res.status === 429) {
    throw new RateLimitError(
      await readDetail(
        res,
        "Too many requests. Wait a moment before requesting another code.",
      ),
    );
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? ` — ${body.slice(0, 300)}` : "";
    } catch {
      /* ignore */
    }
    throw new Error(
      `Couldn't send a code (${res.status} ${res.statusText})${detail}`,
    );
  }

  try {
    return (await res.json()) as RequestCodeResponse;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from /auth/request-code: ${msg}`);
  }
}

/**
 * Step 2 of the two-step (2FA) sign-in: verify the emailed code.
 *
 * On success, persists the bearer token and returns the authenticated user.
 *   - 403 → AccessDeniedError (the code is invalid or has expired).
 *   - 429 → RateLimitError (too many attempts; the email/code is temporarily
 *           locked — request a fresh code).
 */
export async function authVerifyCode(email: string, code: string): Promise<AuthUser> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/auth/verify`, {
      method: "POST",
      credentials: "include",   // accept + store the httpOnly Set-Cookie
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email, code }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting /auth/verify: ${msg}`);
  }

  if (res.status === 403) {
    throw new AccessDeniedError(
      await readDetail(res, "That code is invalid or has expired. Try again."),
    );
  }

  if (res.status === 429) {
    throw new RateLimitError(
      await readDetail(
        res,
        "Too many attempts — this code is locked. Request a new one to continue.",
      ),
    );
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? ` — ${body.slice(0, 300)}` : "";
    } catch {
      /* ignore */
    }
    throw new Error(
      `Verification failed (${res.status} ${res.statusText})${detail}`,
    );
  }

  let data: VerifyCodeResponse;
  try {
    data = (await res.json()) as VerifyCodeResponse;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from /auth/verify: ${msg}`);
  }

  // The session token is stored by the browser as an httpOnly cookie (Set-Cookie on
  // /auth/verify) — NOT in JS-readable localStorage — so XSS cannot exfiltrate it.
  return { email: data.email, role: data.role };
}

/**
 * ENV-GATED demo sign-in (no email/SMTP). Only works when the backend has
 * TAXLENS_DEMO_PASSWORD set — otherwise the endpoint 404s and this rejects. On
 * success the session lands as the same httpOnly cookie as {@link authVerifyCode}.
 *   - 404 → demo mode disabled on the server.
 *   - 403 → AccessDeniedError (wrong password or non-allowlisted email).
 *   - 429 → RateLimitError (too many attempts from this IP).
 */
export async function demoLogin(email: string, password: string): Promise<AuthUser> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/auth/demo`, {
      method: "POST",
      credentials: "include",   // accept + store the httpOnly Set-Cookie
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting /auth/demo: ${msg}`);
  }

  if (res.status === 404) {
    throw new AccessDeniedError("Demo sign-in is not enabled on this server.");
  }
  if (res.status === 403) {
    throw new AccessDeniedError(
      await readDetail(res, "Demo sign-in failed — check the email and password."),
    );
  }
  if (res.status === 429) {
    throw new RateLimitError(
      await readDetail(res, "Too many demo attempts. Try again in a few minutes."),
    );
  }
  if (!res.ok) {
    throw new Error(`Demo sign-in failed (${res.status} ${res.statusText})`);
  }

  let data: VerifyCodeResponse;
  try {
    data = (await res.json()) as VerifyCodeResponse;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from /auth/demo: ${msg}`);
  }
  return { email: data.email, role: data.role };
}

/**
 * Start an anonymous guest session (only when the backend sets TAXLENS_GUEST).
 * 404 → guest access is off; 429 → too many guest sessions from this network.
 */
export async function guestLogin(): Promise<AuthUser> {
  let res: Response;
  try {
    res = await fetch(`${BASE}/auth/guest`, {
      method: "POST",
      credentials: "include",
      headers: { Accept: "application/json" },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting /auth/guest: ${msg}`);
  }
  if (res.status === 404) throw new AccessDeniedError("Guest access is not enabled on this server.");
  if (res.status === 429) {
    throw new RateLimitError(await readDetail(res, "Too many guest sessions. Try again later."));
  }
  if (!res.ok) throw new Error(`Guest sign-in failed (${res.status} ${res.statusText})`);
  const data = (await res.json()) as AuthUser;
  return { email: data.email, role: data.role };
}

/**
 * Restore the current session from the stored token.
 * Throws AuthError (via request) on 401 — caller should treat that as logged-out.
 */
export function authMe(): Promise<AuthUser> {
  return request<AuthUser>("/auth/me");
}

/**
 * End the session. Always clears the local token, even if the network call
 * fails, so the UI returns to login regardless.
 */
export async function authLogout(): Promise<void> {
  try {
    await request<{ ok: boolean }>("/auth/logout", { method: "POST" });
  } catch {
    /* token may already be invalid; the local clear below is what matters */
  } finally {
    clearToken();
  }
}

// -----------------------------------------------------------------------------
// Readability — Plain-English ⇄ Professional reading level (see §2).
// -----------------------------------------------------------------------------

/** The reader's preferred register: "plain" = simpler/shorter, jargon expanded;
 *  "pro" = the professional register. Passed to AI calls as `level`. */
export type ReadingLevel = "plain" | "pro";

// -----------------------------------------------------------------------------
// Per-page AI assistant (see §3) — explain-on-click + docked copilot help.
// -----------------------------------------------------------------------------

/**
 * A stable description of what a page is showing, registered by each page via
 * `usePageAssistant` and sent to the assistant so its answers are page-aware.
 * `summary` is a short human blurb; `data` is small structured context (e.g. the
 * current query, selected countries, treaty corridor) — keep it compact.
 */
export interface PageContext {
  page: string;
  title: string;
  summary?: string;
  data?: Record<string, unknown>;
}

/**
 * Result of POST /api/assistant/explain — a grounded, plain answer about the
 * current page or a clicked term/figure. `mode` is "live" (LLM synthesized),
 * "degraded" (LLM tried but failed → deterministic fallback), or "mock" (no key).
 * `grounded` is true when the answer is backed by KB evidence. `citations` and
 * `glossary` are optional supporting context.
 */
export interface AssistantExplain {
  answer: string;
  mode: "live" | "degraded" | "mock";
  grounded: boolean;
  citations?: { family: string; title: string; url: string }[];
  glossary?: { term: string; definition: string }[];
}

/**
 * Result of GET /api/assistant/help?page= — the static page-help card that
 * powers the copilot dock's default state (works with zero LLM).
 */
export interface AssistantHelp {
  page: string;
  title: string;
  blurb: string;
  tips: string[];
}

/**
 * Ask the assistant to explain the current page, a clicked selection, or a typed
 * question — grounded in the KB. `level` tunes the register (plain vs pro).
 * `context` is a short summary of what's on screen (capped server-side).
 */
export function assistantExplain(body: {
  page: string;
  question?: string;
  selection?: string;
  context?: string;
  level?: ReadingLevel;
}): Promise<AssistantExplain> {
  return request<AssistantExplain>("/assistant/explain", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

/** Fetch the static page-help card for a page id (default copilot-dock state). */
export function assistantHelp(page: string): Promise<AssistantHelp> {
  return request<AssistantHelp>(`/assistant/help${qs({ page })}`);
}

// -----------------------------------------------------------------------------
// Action agent — propose → approve each step → execute (see §4). Never auto-acts.
// -----------------------------------------------------------------------------

/** The whitelist of tools the action agent may plan/execute. `admin_*` tools are
 *  role-gated server-side; `feed_digest` reuses the §5 digest engine. */
export type ToolName =
  | "ask"
  | "compare"
  | "treaty"
  | "scenario"
  | "feed_digest"
  | "memo"
  | "admin_add_source"
  | "admin_add_user"
  | "admin_set_model";

/**
 * One proposed step in an agent plan. `writes` marks a mutating step; when
 * `requires_role` is set (e.g. "admin"), the UI shows a shield and the server
 * enforces the role on `act`. `args` may be partial — the UI fills the rest.
 */
export interface AgentStep {
  id: string;
  tool: ToolName;
  label: string;
  args: Record<string, unknown>;
  writes: boolean;
  requires_role?: string;
}

/**
 * A proposed plan for a goal (POST /api/agent/plan). `mode` reflects whether the
 * LLM planned it ("live"/"degraded") or the deterministic keyword planner
 * ("mock") produced the steps. Nothing runs until the user approves each step.
 */
export interface AgentPlan {
  summary: string;
  mode: string;
  steps: AgentStep[];
}

/**
 * The result of executing ONE approved step (POST /api/agent/act). `ok` is false
 * with an `error` message on failure (e.g. 403 for an admin tool run by a
 * non-admin); `result` is the underlying engine's output when `ok`.
 */
export interface AgentActResult {
  tool: string;
  ok: boolean;
  result: unknown;
  error?: string;
}

/**
 * Ask the agent to propose a plan for a natural-language goal. `page`/`context`
 * give it awareness of where the user is. Returns steps to approve — nothing runs.
 */
export function agentPlan(
  goal: string,
  page?: string,
  context?: string,
): Promise<AgentPlan> {
  return request<AgentPlan>("/agent/plan", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ goal, page, context }),
  });
}

/**
 * Execute ONE approved step by dispatching to the real underlying engine. Admin
 * tools are enforced server-side (a non-admin gets `{ ok:false }` / 403).
 */
export function agentAct(
  tool: ToolName,
  args: Record<string, unknown>,
): Promise<AgentActResult> {
  return request<AgentActResult>("/agent/act", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ tool, args }),
  });
}

// -----------------------------------------------------------------------------
// Well-covered jurisdictions
// -----------------------------------------------------------------------------

/**
 * Every jurisdiction the knowledge base covers (ISO-2 value). All have CIT; most
 * carry CGT / VAT / top-PIT (EY + OECD), 30 have the OECD tax wedge, and the 8
 * majors additionally carry PwC withholding + social-security rates. Used in the
 * Compare / Treaty country pickers; gaps render as "—" (never guessed).
 */
export const JURISDICTIONS: { iso: string; name: string }[] = [
  { iso: "AR", name: "Argentina" },
  { iso: "AU", name: "Australia" },
  { iso: "AT", name: "Austria" },
  { iso: "BE", name: "Belgium" },
  { iso: "BM", name: "Bermuda" },
  { iso: "BR", name: "Brazil" },
  { iso: "CA", name: "Canada" },
  { iso: "KY", name: "Cayman Islands" },
  { iso: "CN", name: "China" },
  { iso: "CY", name: "Cyprus" },
  { iso: "CZ", name: "Czechia" },
  { iso: "DK", name: "Denmark" },
  { iso: "EG", name: "Egypt" },
  { iso: "EE", name: "Estonia" },
  { iso: "FI", name: "Finland" },
  { iso: "FR", name: "France" },
  { iso: "DE", name: "Germany" },
  { iso: "GR", name: "Greece" },
  { iso: "HK", name: "Hong Kong" },
  { iso: "HU", name: "Hungary" },
  { iso: "IN", name: "India" },
  { iso: "ID", name: "Indonesia" },
  { iso: "IE", name: "Ireland" },
  { iso: "IL", name: "Israel" },
  { iso: "IT", name: "Italy" },
  { iso: "JP", name: "Japan" },
  { iso: "LU", name: "Luxembourg" },
  { iso: "MY", name: "Malaysia" },
  { iso: "MT", name: "Malta" },
  { iso: "MX", name: "Mexico" },
  { iso: "NL", name: "Netherlands" },
  { iso: "NZ", name: "New Zealand" },
  { iso: "NG", name: "Nigeria" },
  { iso: "NO", name: "Norway" },
  { iso: "PH", name: "Philippines" },
  { iso: "PL", name: "Poland" },
  { iso: "PT", name: "Portugal" },
  { iso: "QA", name: "Qatar" },
  { iso: "RO", name: "Romania" },
  { iso: "SA", name: "Saudi Arabia" },
  { iso: "SG", name: "Singapore" },
  { iso: "ZA", name: "South Africa" },
  { iso: "KR", name: "South Korea" },
  { iso: "ES", name: "Spain" },
  { iso: "SE", name: "Sweden" },
  { iso: "CH", name: "Switzerland" },
  { iso: "TH", name: "Thailand" },
  { iso: "TR", name: "Turkey" },
  { iso: "AE", name: "United Arab Emirates" },
  { iso: "GB", name: "United Kingdom" },
  { iso: "US", name: "United States" },
  { iso: "VN", name: "Vietnam" },
];

// -----------------------------------------------------------------------------
// Countries directory — GET /api/countries
// -----------------------------------------------------------------------------

/**
 * One jurisdiction the knowledge base knows about, with coverage flags so the UI
 * can filter/disable pickers. `has_rates` = at least one tax rate is on file;
 * `has_revenue` = at least one macro/revenue statistic is on file. Sorted by
 * `name` server-side.
 */
export interface CountryInfo {
  iso2: string;
  iso3: string;
  name: string;
  has_rates: boolean;
  has_revenue: boolean;
}

/** The full countries directory (ISO codes, display name, coverage flags). */
export function getCountries(): Promise<CountryInfo[]> {
  return request<CountryInfo[]>("/countries");
}

// -----------------------------------------------------------------------------
// Compare API
// -----------------------------------------------------------------------------

/** A single comparable fact for one country in the compare grid. */
export interface CompareFact {
  label: string;
  value: string;
  families: string[];
  verified: boolean;
}

/** One country column in the compare response. */
export interface CompareCountry {
  iso: string;
  country: string;
  found: boolean;
  facts: Record<string, CompareFact>;
}

/** Full response from GET /api/compare. */
export interface CompareResponse {
  countries: CompareCountry[];
}

/**
 * Side-by-side compare of key tax facts across jurisdictions.
 * Pass ISO-2 codes (e.g. ["US", "IE", "DE"]).
 */
export function compare(countries: string[]): Promise<CompareResponse> {
  return request<CompareResponse>(`/compare${qs({ countries: countries.join(",") })}`);
}

// -----------------------------------------------------------------------------
// Treaty API
// -----------------------------------------------------------------------------

/**
 * A PRIMARY tax-law authority record (e.g. IRS Table 1) backing a treaty figure.
 * When present, the figure is verified against primary authority — the UI shows a
 * "Primary authority" callout citing the treaty article + the official source.
 */
export interface PrimaryRecord {
  rate: string;
  condition?: string | null;
  article?: string | null;
  authority: string; // e.g. "IRS"
  source_slug?: string;
  official_url?: string | null;
  snippet?: string | null;
  rev?: string | null;
}

/**
 * Full response from GET /api/treaty. The tail (answer / claims / passages /
 * corroboration / mode / not_found) mirrors {@link AskResponse}, fully cited.
 */
export interface TreatyResponse {
  from: string;
  from_iso: string;
  to: string;
  to_iso: string;
  type: string;
  statutory_rate: string;
  /** The actual reduced rate under the A→B tax treaty (from structured treaty data), or null. */
  treaty_rate?: string | null;
  has_treaty?: boolean;
  treaty?: { partner: string; dividends: string; interest: string; royalties: string; source: string } | null;
  answer: string;
  claims: Claim[];
  passages: Passage[];
  corroboration: Corroboration;
  mode: "live" | "mock";
  degraded?: boolean;
  not_found: boolean;
  /**
   * Treaty figures are summary rate cells with no article / ownership / holding-period
   * / LOB conditions encoded — always true here. The UI must show a "requires manual
   * review" banner and never present the rate as authoritative.
   */
  manual_review?: boolean;
  manual_review_reason?: string;
  /** PRIMARY tax-law authority record backing this corridor (IRS Table 1), or null. */
  primary?: PrimaryRecord | null;
  /** A grounded worked example for this treaty flow (treaty vs statutory), or null. */
  worked_example?: WorkedExample | null;
  /** Curated forms & rules relevant to this treaty flow (reference data). */
  relevant_forms?: FormRule[];
  /** Optional AI one-liner on which forms/rules matter here. */
  forms_note?: string | null;
}

/**
 * Look up the treaty withholding treatment for a payment type flowing from
 * `src` to `dst` (both ISO-2). `type` is e.g. "dividends", "interest",
 * "royalties".
 */
export function treaty(src: string, dst: string, type: string): Promise<TreatyResponse> {
  return request<TreatyResponse>(`/treaty${qs({ src, dst, type })}`);
}

// -----------------------------------------------------------------------------
// Scenario API — multi-hop cross-border reasoning (POST /api/scenario)
// -----------------------------------------------------------------------------

/** One payment leg the user defines in the structure. */
export interface ScenarioFlow {
  from_iso: string;
  to_iso: string;
  type: "dividends" | "interest" | "royalties";
  amount?: number | null;
}

/** The resolved analysis of one leg. */
export interface ScenarioLeg {
  from_iso: string;
  from_name: string;
  to_iso: string;
  to_name: string;
  type: string;
  statutory?: { rate: number; families: string[] };
  treaty?: { rate: number; article?: string; authority?: string; condition?: string; primary: boolean };
  applicable_rate: number | null;
  basis: string;
  primary_backed: boolean;
  amount?: number;
  tax?: number;
  notes: string[];
  citations: { source: string; kind?: string; locator?: string; url?: string }[];
}

export interface ScenarioRisk {
  kind: string;
  where?: string;
  detail: string;
}

/** Full response from POST /api/scenario. */
export interface ScenarioResponse {
  legs: ScenarioLeg[];
  total_tax: number | null;
  effective_rate: number | null;
  risks: ScenarioRisk[];
  summary: string;
  /** A structured, client-ready withholding brief (deterministic, grounded). */
  brief: string;
  /** Optional LLM-polished prose version of the brief (BYOK); null when unavailable. */
  brief_ai?: string | null;
  corroboration: { total_legs: number; primary_backed_legs: number; statutory_only_legs: number };
  not_grounded: boolean;
}

/** Reason over a multi-entity, multi-hop structure. */
export function scenario(flows: ScenarioFlow[]): Promise<ScenarioResponse> {
  return request<ScenarioResponse>("/scenario", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ flows }),
  });
}

// -----------------------------------------------------------------------------
// Structure API — holding-structure optimizer (POST /api/structure)
// -----------------------------------------------------------------------------

/** Source-corroboration level for a route (same ladder the memo uses). */
export type StructureConfidence = "high" | "medium" | "low";

/** One dividend hop (payer → recipient) inside a route. */
export interface StructureHop {
  from_iso: string;
  from_name: string;
  to_iso: string;
  to_name: string;
  /** Dividend WHT % applied on this hop, or null when the KB has no figure. */
  rate: number | null;
  /**
   * Where the rate came from, e.g. "treaty (primary — IRS Table 1)" or
   * "statutory (domestic rate — treaty may reduce)". Free-form prefix-matched
   * by the UI ("treaty…" / "statutory…"), like ScenarioLeg.basis.
   */
  basis: string;
  /** True only when a PRIMARY authority (IRS treaty table) backs the rate. */
  primary_backed: boolean;
  /** Human source line for the figure (family + locator). "" only when rate is null. */
  source: string;
  /** Optional official/source link for the figure. */
  url?: string | null;
  /** Optional per-hop caveat (treaty condition, or the domestic-rate note). */
  note?: string | null;
}

/** One ranked repatriation route (ownership chain parent-first). */
export interface StructureRoute {
  /** Ownership chain top-down, parent first — e.g. ["US","NL","DE"]. */
  path: string[];
  /** Display names, same order as `path`. */
  path_names: string[];
  /** Dividend-flow legs, sub → … → parent order. */
  hops: StructureHop[];
  /** % of the sub's dividend that reaches the parent (0–100), or null when any hop is unpriced. */
  retention_pct: number | null;
  /** 100 − retention (withholding leakage), or null when incomplete. */
  leakage_pct: number | null;
  confidence: StructureConfidence;
  /** True when the route reads as treaty shopping via a conduit holdco (PPT exposure). */
  ppt_flag: boolean;
  /** Why the PPT flag was raised (rendered in the caution banner when present). */
  ppt_reason?: string | null;
  /** Extra route-level caveats (e.g. which hop has no WHT coverage). */
  notes?: string[];
}

/** Full response from POST /api/structure. Routes arrive ranked best-first. */
export interface StructureResult {
  parent_iso: string;
  parent_name: string;
  sub_iso: string;
  sub_name: string;
  /** Holdco candidates actually evaluated (user-picked, or the engine's default set). */
  holdcos_considered: string[];
  routes: StructureRoute[];
  /** Honest scope line from the engine, rendered under the results. */
  disclaimer: string;
}

// ---- Raw engine shapes (what /api/structure actually returns) — adapted below
// into the UI-facing StructureResult. Never re-exported.
interface RawStructureHop {
  from: string;
  from_name: string;
  to: string;
  to_name: string;
  wht_pct: number | null;
  source: string;
  basis: string;
  // Primary (IRS Table 1) extras:
  article?: string | null;
  condition?: string | null;
  official_url?: string | null;
  // Domestic-rate extras:
  tax_year?: string | null;
  note?: string | null;
}

interface RawStructureRoute {
  path: string[];
  path_names: string[];
  hops: RawStructureHop[];
  retention_pct: number | null;
  leakage_pct: number | null;
  confidence: "high" | "medium" | "incomplete";
  flags: string[];
}

interface RawStructureResult {
  parent?: { iso: string; name: string };
  sub?: { iso: string; name: string };
  routes: RawStructureRoute[];
  disclaimer: string;
  /** The engine reports failures in-body with HTTP 200. */
  error?: string;
  unresolved_holdcos?: string[];
}

/** The engine's PPT flag string (adaptStructureRoute splits it out of `flags`). */
const PPT_FLAG_PREFIX = "PPT/conduit risk";

function adaptStructureHop(h: RawStructureHop): StructureHop {
  const primary = h.basis === "treaty (primary authority)";
  // Normalize the engine's basis strings to the "treaty…" / "statutory…"
  // prefixes the UI chips match on; an unpriced hop keeps its honest basis.
  const basis = primary
    ? "treaty (primary — IRS Table 1)"
    : h.basis === "domestic statutory rate"
      ? "statutory (domestic rate — treaty may reduce)"
      : h.basis;
  let source = h.source;
  if (primary && h.article) source = `${h.source} — Art. ${h.article}`;
  if (!primary && h.tax_year) source = `${h.source} (${h.tax_year})`;
  return {
    from_iso: h.from,
    from_name: h.from_name,
    to_iso: h.to,
    to_name: h.to_name,
    rate: h.wht_pct,
    basis,
    primary_backed: primary,
    source: h.wht_pct === null ? "" : source,
    url: h.official_url ?? null,
    note: (primary ? h.condition : h.note) ?? null,
  };
}

function adaptStructureRoute(r: RawStructureRoute): StructureRoute {
  const flags = r.flags ?? [];
  const ppt = flags.find((f) => f.startsWith(PPT_FLAG_PREFIX)) ?? null;
  return {
    path: r.path,
    path_names: r.path_names,
    hops: (r.hops ?? []).map(adaptStructureHop),
    retention_pct: r.retention_pct,
    leakage_pct: r.leakage_pct,
    confidence: r.confidence === "incomplete" ? "low" : r.confidence,
    ppt_flag: ppt !== null,
    ppt_reason: ppt,
    notes: flags.filter((f) => f !== ppt),
  };
}

/** Rank Parent→(Holdco→)Sub dividend-repatriation routes by withholding leakage. */
export async function postStructure(body: {
  parent: string;            // ISO-2 ultimate parent
  sub: string;               // ISO-2 operating subsidiary
  holdcos?: string[];        // optional ISO-2 candidates; omitted = backend's suggested set
}): Promise<StructureResult> {
  const raw = await request<RawStructureResult>("/structure", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  // Engine failures arrive as {error, routes: []} with HTTP 200 — surface them
  // as thrown errors so pages render their standard error card.
  if (raw.error) throw new Error(raw.error);
  const routes = (raw.routes ?? []).map(adaptStructureRoute);
  return {
    parent_iso: raw.parent?.iso ?? body.parent,
    parent_name: raw.parent?.name ?? body.parent,
    sub_iso: raw.sub?.iso ?? body.sub,
    sub_name: raw.sub?.name ?? body.sub,
    // Holdcos actually evaluated = the middle jurisdiction of every via-route.
    holdcos_considered: [...new Set(routes.filter((r) => r.path.length > 2).map((r) => r.path[1]))],
    routes,
    disclaimer: raw.disclaimer ?? "",
  };
}

// -----------------------------------------------------------------------------
// Follows API — per-user country follows + grounded alerts (/api/follows)
// -----------------------------------------------------------------------------

/** One followed country (GET /api/follows). */
export interface FollowedCountry {
  iso: string;
  name: string;
  followed_at: string;
  /** Unseen law-change + news alerts since the follow was last marked seen. */
  alert_count: number;
}

/** One grounded alert for a followed country (GET /api/follows/alerts). */
export interface FollowAlert {
  iso: string;
  name: string;
  kind: "law-change" | "news";
  title: string;
  detail: string;
  url: string;
  detected_at: string;
}

export function getFollows(): Promise<FollowedCountry[]> {
  return request<FollowedCountry[]>("/follows");
}

/** Follow a country (ISO2/ISO3/name — the backend resolves and stores ISO2). */
export function followCountry(iso: string): Promise<{ iso: string; ok: boolean }> {
  return request<{ iso: string; ok: boolean }>("/follows", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ iso }),
  });
}

export function unfollowCountry(iso: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/follows/${encodeURIComponent(iso)}`, {
    method: "DELETE",
  });
}

/** Alerts for all followed countries, newest first (≤50). */
export function getAlerts(): Promise<FollowAlert[]> {
  return request<FollowAlert[]>("/follows/alerts");
}

/** Stamp all follows as seen — clears the alert counters. */
export function markAlertsSeen(): Promise<{ seen: number }> {
  return request<{ seen: number }>("/follows/seen", { method: "POST" });
}

// -----------------------------------------------------------------------------
// Admin API (admin role only)
// -----------------------------------------------------------------------------

/** One allow-listed user row (GET /api/admin/users). */
export interface AdminUser {
  email: string;
  role: UserRole;
  added_at: string;
  added_by: string;
}

/** Usage analytics (GET /api/admin/analytics). */
export interface AdminAnalytics {
  totals: Record<string, number>;
  top_queries: { query: string; count: number }[];
  by_user: { email: string; count: number }[];
  user_count: number;
}

/** One audit-log entry (GET /api/admin/audit). */
export interface AdminAuditEntry {
  ts: string;
  email: string;
  action: string;
  detail: string;
}

/** Server settings (GET/POST /api/admin/settings). */
export interface AdminSettings {
  gemini_model: string;
  has_gemini_key: boolean;
  smtp_user: string;
  has_smtp_password: boolean;
  live: boolean;
  email_2fa: boolean;
}

/** List the access allow-list. */
export function adminUsers(): Promise<AdminUser[]> {
  return request<AdminUser[]>("/admin/users");
}

/** Add (or update the role of) an allow-listed user. */
export function adminAddUser(email: string, role: UserRole): Promise<AdminUser> {
  return request<AdminUser>("/admin/users", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, role }),
  });
}

/** Remove a user from the access allow-list. */
export function adminRemoveUser(email: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/admin/users${qs({ email })}`, {
    method: "DELETE",
  });
}

/** Usage analytics summary. */
export function adminAnalytics(): Promise<AdminAnalytics> {
  return request<AdminAnalytics>("/admin/analytics");
}

/** Recent audit-log entries (defaults to the server's cap; pass `limit` to bound). */
export function adminAudit(limit?: number): Promise<AdminAuditEntry[]> {
  return request<AdminAuditEntry[]>(`/admin/audit${qs({ limit })}`);
}

/** Read the current server settings. */
export function adminGetSettings(): Promise<AdminSettings> {
  return request<AdminSettings>("/admin/settings");
}

/** Update server settings (currently just the Gemini model). */
export function adminSetSettings(settings: { gemini_model: string }): Promise<AdminSettings> {
  return request<AdminSettings>("/admin/settings", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
}

/** One tier in the news-credibility rubric (`score` reflects any admin edit). */
export interface CredTier {
  tier: string;
  score: number;
  label: string;
  blurb: string;
  /** The built-in score before any admin edit. */
  default_score: number;
}

/** GET /api/admin/feed-rubric — the tier ladder + admin overrides / edits / exclusions. */
export interface FeedRubric {
  tiers: CredTier[];
  /** publisher-keyword (lowercase) -> tier key. */
  overrides: Record<string, string>;
  /** tier key -> admin-edited score. */
  tier_scores: Record<string, number>;
  /** publisher keywords hidden from the feed. */
  excluded: string[];
}

/** Read the feed credibility rubric (admin only). */
export function adminGetFeedRubric(): Promise<FeedRubric> {
  return request<FeedRubric>("/admin/feed-rubric");
}

/**
 * Tune the rubric (admin only). Actions:
 *   pin     {action:"pin", publisher, tier}   · unpin {action:"unpin", publisher}
 *   exclude {action:"exclude", publisher}     · include {action:"include", publisher}
 *   score   {action:"score", tier, score?}    (omit score to reset to default)
 */
export function adminSetFeedRubric(body: {
  action: "pin" | "unpin" | "exclude" | "include" | "score";
  publisher?: string;
  tier?: string;
  score?: number;
}): Promise<{ ok: boolean } & FeedRubric> {
  return request("/admin/feed-rubric", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// -----------------------------------------------------------------------------
// Dev API (dev or admin role)
// -----------------------------------------------------------------------------

/** Diagnostics (GET /api/dev/health). */
export interface DevHealth {
  db_path: string;
  mode: "live" | "mock";
  python: string;
  platform: string;
  tables: Record<string, number | null>;
}

/** Result of a read-only SQL query (POST /api/dev/sql). */
export interface DevSqlResult {
  columns: string[];
  rows: unknown[][];
  truncated: boolean;
}

/** Retrieval inspector result (POST /api/dev/retrieve). */
export interface DevRetrieveResult {
  detected_country: string;
  structured_facts: Record<
    string,
    { family: string; value: string; locator: string }[]
  >;
  fts_hits: {
    page_id: number;
    source: string;
    section: string;
    country: string;
    snippet: string;
  }[];
}

/** Backend diagnostics: db path, mode, runtime, and per-table row counts. */
export function devHealth(): Promise<DevHealth> {
  return request<DevHealth>("/dev/health");
}

/**
 * Run a read-only SQL query against the knowledge-base DB. The server rejects
 * non-SELECT statements with a 400; this surfaces the server's `detail` as the
 * thrown error message.
 */
export async function devSql(sql: string): Promise<DevSqlResult> {
  const token = getToken();
  const authHeader: Record<string, string> = token
    ? { Authorization: `Bearer ${token}` }
    : {};

  let res: Response;
  try {
    res = await fetch(`${BASE}/dev/sql`, {
      method: "POST",
      credentials: "include",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        ...authHeader,
      },
      body: JSON.stringify({ sql }),
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Network error contacting /dev/sql: ${msg}`);
  }

  if (res.status === 401) {
    clearToken();
    throw new AuthError("Session expired — please sign in again.");
  }

  // A 400 carries the server's validation detail (e.g. "only SELECT allowed").
  if (res.status === 400) {
    throw new Error(await readDetail(res, "Query rejected."));
  }

  if (!res.ok) {
    let detail = "";
    try {
      const body = await res.text();
      detail = body ? ` — ${body.slice(0, 300)}` : "";
    } catch {
      /* ignore */
    }
    throw new Error(`Request to /dev/sql failed (${res.status} ${res.statusText})${detail}`);
  }

  try {
    return (await res.json()) as DevSqlResult;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON from /dev/sql: ${msg}`);
  }
}

/**
 * Inspect what the retrieval layer pulls for a query: the detected country,
 * the structured facts by key, and the full-text-search hits.
 */
export function devRetrieve(query: string): Promise<DevRetrieveResult> {
  return request<DevRetrieveResult>("/dev/retrieve", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query }),
  });
}

// -----------------------------------------------------------------------------
// Coverage matrix + QC (dev/admin) — GET /api/dev/coverage, /api/dev/qc
// -----------------------------------------------------------------------------

export type CoverageStatus = "verified" | "single" | "missing";

/** One cell of the coverage matrix. */
export interface CoverageCell {
  status: CoverageStatus;
  families: number;
  flagged: boolean;
}

/** One country row of the coverage matrix. */
export interface CoverageRow {
  iso: string;
  country: string;
  present: number;
  verified: number;
  cells: Record<string, CoverageCell>;
}

/** GET /api/dev/coverage. */
export interface CoverageMatrix {
  fact_keys: string[];
  labels: Record<string, string>;
  countries: CoverageRow[];
  summary: {
    countries: number;
    fact_keys: number;
    cells_total: number;
    cells_present: number;
    cells_verified: number;
    cells_missing: number;
    pct_present: number;
    pct_verified: number;
  };
}

/** One cached LLM source-check finding. */
export interface QcFinding {
  iso: string;
  fact_key: string;
  family: string;
  value: string;
  status: "unsupported" | "unclear";
  note: string;
  checked_at: string;
}

/** GET /api/dev/qc. */
export interface QcReport {
  findings: QcFinding[];
  last_run: string | null;
  counts: Record<string, number>;
}

/** Country × fact-key coverage matrix. */
export function devCoverage(): Promise<CoverageMatrix> {
  return request<CoverageMatrix>("/dev/coverage");
}

/** Latest cached double-check (QC) findings. */
export function devQc(): Promise<QcReport> {
  return request<QcReport>("/dev/qc");
}

// -----------------------------------------------------------------------------
// Chat history (per-user conversations)
// -----------------------------------------------------------------------------

/** One conversation in the sidebar list (GET /api/conversations). */
export interface ConversationSummary {
  id: number;
  title: string;
  created_at: string;
  updated_at: string;
}

/** One turn in a conversation. Assistant turns carry the full saved answer. */
export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  /** Full saved AskResponse for assistant turns; null for user turns. */
  response: AskResponse | null;
  created_at: string;
}

/** A full conversation with its messages (GET /api/conversations/{id}). */
export interface ConversationDetail extends ConversationSummary {
  messages: ChatMessage[];
}

/** List the current user's conversations, most-recently-updated first. */
export function listConversations(): Promise<ConversationSummary[]> {
  return request<ConversationSummary[]>("/conversations");
}

/** Fetch one conversation (with all messages) the current user owns. */
export function getConversation(id: number): Promise<ConversationDetail> {
  return request<ConversationDetail>(`/conversations/${encodeURIComponent(String(id))}`);
}

/** Rename a conversation. */
export function renameConversation(id: number, title: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/conversations/${encodeURIComponent(String(id))}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

/** Delete a conversation and all its messages. */
export function deleteConversation(id: number): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(`/conversations/${encodeURIComponent(String(id))}`, {
    method: "DELETE",
  });
}

// -----------------------------------------------------------------------------
// V2 — Personalization, guided-trust onboarding, and image-decode vision
// (see BUILD_CONTRACT_V2.md §2–§4). All endpoints require auth.
// -----------------------------------------------------------------------------

/**
 * The signed-in user's profile — powers personalized greetings, the default
 * reading level, and the personalization context threaded into AI prompts.
 * `display_name` defaults to the email local-part; `jurisdictions` are ISO-2
 * codes the user focuses on; `reading_default` seeds the session reading level;
 * `onboarded` gates the first-run guided tour.
 */
export interface Profile {
  email: string;
  display_name: string;
  role_title: string;
  jurisdictions: string[];
  reading_default: ReadingLevel;
  onboarded: boolean;
}

/**
 * One "why you can trust TaxLens" point shown to AI-skeptical tax pros during
 * onboarding and in the dock's trust panel (grounded-only, cited, honest, etc.).
 */
export interface TrustPoint {
  title: string;
  body: string;
}

/**
 * GET /api/onboarding — everything the guided first-run tour needs: whether the
 * user is already `onboarded`, the ordered `steps`, the `trust_points` written to
 * convince a skeptic, and a personalized `greeting`.
 */
export interface OnboardingState {
  onboarded: boolean;
  steps: { id: string; title: string; body: string }[];
  trust_points: TrustPoint[];
  greeting: string;
}

/**
 * Result of POST /api/assistant/vision — the assistant reads an uploaded
 * screenshot/photo. `decoded` is what the image shows (form name/number, tax
 * code, key figures); `answer` explains it, grounded in the user's sources where
 * possible. `mode` is "live" (vision LLM read it), "degraded" (vision tried but
 * failed → deterministic fallback), or "mock" (no vision key). `grounded` is true
 * when KB evidence backs the answer. `citations`/`glossary`/`followups` are
 * optional supporting context; `followups` render as clickable suggestion chips.
 */
export interface VisionResult {
  decoded: string;
  answer: string;
  mode: "live" | "degraded" | "mock";
  grounded: boolean;
  citations?: { family: string; title: string; url: string }[];
  glossary?: { term: string; definition: string }[];
  followups?: string[];
}

/** The current user's profile (GET /api/profile). */
export function getProfile(): Promise<Profile> {
  return request<Profile>("/profile");
}

/**
 * Update the current user's profile (POST /api/profile). Pass only the fields to
 * change (display name, role title, focus jurisdictions, default reading level);
 * the server whitelists fields and returns the full updated profile.
 */
export function updateProfile(patch: Partial<Profile>): Promise<Profile> {
  return request<Profile>("/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
}

/** Fetch the guided-onboarding state, steps, trust points, and greeting. */
export function getOnboarding(): Promise<OnboardingState> {
  return request<OnboardingState>("/onboarding");
}

/** Mark the current user's onboarding as complete (POST /api/onboarding/complete). */
export async function completeOnboarding(): Promise<void> {
  await request<{ ok: boolean }>("/onboarding/complete", { method: "POST" });
}

/**
 * Decode an uploaded screenshot/photo (POST /api/assistant/vision). `image` is a
 * client-downscaled `data:image/...;base64,...` URL (never a remote URL — the
 * server only accepts data URIs). Optional `question` focuses the read, `page`
 * gives page context, and `level` tunes the register (plain vs pro).
 */
export function assistantVision(body: {
  image: string;
  question?: string;
  page?: string;
  level?: ReadingLevel;
}): Promise<VisionResult> {
  return request<VisionResult>("/assistant/vision", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

// -----------------------------------------------------------------------------
// V3 — Multi-agent team (concurrent specialist agents at runtime).
// A single goal is routed to a team of specialists that run CONCURRENTLY on the
// backend: mostly DETERMINISTIC engines (research / corroboration / treaty /
// scenario / news), with the LLM used only for the Writer synthesis + optional
// Vision. The whole team is visible in the UI. Requires auth. See BUILD_CONTRACT_V3.
// -----------------------------------------------------------------------------

/**
 * One specialist agent in the team as reported back to the UI. `kind` is
 * "deterministic" (a KB engine, no LLM) or "llm" (the Writer / Vision). `status`
 * is "done" (ran and produced a summary), "skipped" (not relevant to this goal),
 * or "error" (failed — the team continues; its summary carries a short reason).
 * `ms` is that specialist's wall-clock time.
 */
export interface TeamAgent {
  name: string;
  role: string;
  kind: "deterministic" | "llm";
  status: "done" | "skipped" | "error";
  summary: string;
  ms: number;
}

/**
 * Result of POST /api/orchestrate — a team of specialist agents' collaborative
 * answer to a `goal`. `mode` is "live" (the Writer LLM synthesized the answer),
 * "degraded" (LLM tried but failed → deterministic corroboration answer), or
 * "mock" (no key → deterministic). `agents` is the visible roster (each with its
 * status/summary/timing); `answer` is the synthesized, grounded final answer;
 * `citations` are supporting sources; `corroboration` is the underlying
 * corroboration summary when available.
 */
export interface AgentTeamResult {
  goal: string;
  mode: "live" | "degraded" | "mock";
  agents: TeamAgent[];
  answer: string;
  citations?: { family: string; title: string; url: string }[];
  corroboration?: unknown;
}

/**
 * Run a goal through the concurrent multi-agent team (POST /api/orchestrate).
 * `image` is an optional client-downscaled `data:image/...;base64,...` URL that
 * activates the Vision specialist. `page` gives page context; `level` tunes the
 * register (plain vs pro) of the Writer's synthesized answer.
 */
export function orchestrate(body: {
  goal: string;
  image?: string;
  page?: string;
  level?: ReadingLevel;
}): Promise<AgentTeamResult> {
  return request<AgentTeamResult>("/orchestrate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}
