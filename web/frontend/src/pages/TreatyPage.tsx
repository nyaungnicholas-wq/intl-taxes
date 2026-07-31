import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowLeftRight,
  ArrowRight,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  SearchX,
  ChevronDown,
  ExternalLink,
  AlertCircle,
  Sparkles,
  FlaskConical,
  Landmark,
  Coins,
  Banknote,
  ScrollText,
  Repeat2,
  Calculator,
  FileText,
  Sparkle,
  KeyRound,
  X,
} from "lucide-react";
import {
  treaty,
  getKeys,
  getCountries,
  JURISDICTIONS,
  type TreatyResponse,
  type Claim,
  type WorkedExample,
  type FormRule,
  type PrimaryRecord,
  type CountryInfo,
} from "../lib/api";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import SourceChip from "../components/SourceChip";
import StatusBadge from "../components/StatusBadge";
import { renderAnswer } from "./ask/renderAnswer";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";

// The three withholding payment types the treaty endpoint understands. `value`
// is the API token; `label`/`Icon` are presentation only.
const PAYMENT_TYPES = [
  { value: "dividends", label: "Dividends", Icon: Coins },
  { value: "interest", label: "Interest", Icon: Banknote },
  { value: "royalties", label: "Royalties", Icon: ScrollText },
] as const;

type PaymentType = (typeof PAYMENT_TYPES)[number]["value"];

function jurisdictionName(iso: string): string {
  return JURISDICTIONS.find((j) => j.iso === iso)?.name ?? iso;
}

/** Render a rate as a percentage: "30" → "30%". Leaves values that already carry
 *  a "%" alone, and anything with no digit untouched; blank → em-dash. */
function pct(value: string | null | undefined): string {
  const v = (value ?? "").toString().trim();
  if (!v) return "—";
  if (v.includes("%")) return v;
  return /\d/.test(v) ? `${v}%` : v;
}

export default function TreatyPage({
  onNavigateToSettings,
}: {
  /** Navigate to the Settings page (wired from App's nav). Optional. */
  onNavigateToSettings?: () => void;
}) {
  const [from, setFrom] = useState<string>("US");
  const [to, setTo] = useState<string>("IE");
  const [type, setType] = useState<PaymentType>("dividends");

  // The countries directory backs the searchable From/To pickers. Fetched once on
  // mount; on failure we fall back to the static JURISDICTIONS list so the pickers
  // still work (they never hard-depend on the network).
  const [countries, setCountries] = useState<CountryInfo[]>([]);

  const [result, setResult] = useState<TreatyResponse | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Whether the user has an active LLM provider — controls the "add your key"
  // banner on mock-mode results. Fetched once on mount. Dismissible per result.
  const [hasActiveProvider, setHasActiveProvider] = useState<boolean | null>(null);
  const [keyBannerDismissed, setKeyBannerDismissed] = useState(false);
  // The exact (from,to,type) that produced `result` — so the headline reflects
  // the looked-up direction, not a since-changed picker.
  const [submitted, setSubmitted] = useState<{
    from: string;
    to: string;
    type: PaymentType;
  } | null>(null);

  const sameJurisdiction = from === to;

  // ---- Register this page with the AI assistant (contract §8) ----------------
  // Describe the From→To corridor + payment type and, once a lookup lands, the
  // statutory/treaty figures — so the docked Copilot can explain what's on screen.
  // Everything is guarded: with no result yet we still register the pending picker
  // selection, and the whole payload stays serializable (strings/booleans only).
  const fromName = jurisdictionName(from);
  const toName = jurisdictionName(to);
  const assistantData = useMemo<Record<string, unknown>>(() => {
    const base: Record<string, unknown> = {
      from,
      to,
      fromName,
      toName,
      type,
      hasResult: !!result,
    };
    if (result && submitted) {
      base.statutoryRate = result.statutory_rate ?? null;
      base.treatyRate = result.treaty_rate ?? null;
      base.notFound = !!result.not_found;
      base.manualReview = !!result.manual_review;
      base.primaryBacked = !!result.primary;
      base.mode = result.mode;
      base.corroboratedFigures = result.corroboration?.verified_claims ?? 0;
      base.totalFigures = result.corroboration?.total_claims ?? 0;
    }
    return base;
  }, [from, to, fromName, toName, type, result, submitted]);

  const assistantSummary = useMemo(() => {
    if (sameJurisdiction) {
      return `Treaty withholding lookup — pick two different jurisdictions (currently both ${fromName}).`;
    }
    if (result && submitted) {
      const stat = result.statutory_rate?.trim() ? pct(result.statutory_rate) : "no statutory rate";
      const treaty = result.treaty_rate && String(result.treaty_rate).trim()
        ? `${pct(result.treaty_rate)} treaty rate`
        : "no cited treaty rate in sources";
      return `${fromName} → ${toName} ${type} withholding: ${stat} statutory, ${treaty}.`;
    }
    return `Treaty withholding lookup for ${fromName} → ${toName} ${type} (not run yet).`;
  }, [sameJurisdiction, result, submitted, fromName, toName, type]);

  usePageAssistant({
    page: "treaty",
    title: "Treaty withholding lookup",
    summary: assistantSummary,
    data: assistantData,
  });

  // Load the countries directory once for the searchable From/To pickers.
  useEffect(() => {
    let cancelled = false;
    getCountries()
      .then((rows) => {
        if (!cancelled && rows.length) setCountries(rows);
      })
      .catch(() => {
        /* fall back to JURISDICTIONS below */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The option pool for the pickers: the live directory when available, otherwise
  // a CountryInfo-shaped view of the static JURISDICTIONS list.
  const countryOptions = useMemo<CountryInfo[]>(() => {
    if (countries.length) return countries;
    return JURISDICTIONS.map((j) => ({
      iso2: j.iso,
      iso3: "",
      name: j.name,
      has_rates: false,
      has_revenue: false,
    }));
  }, [countries]);

  // Check once whether the user has an active LLM provider (for the key banner).
  useEffect(() => {
    let cancelled = false;
    getKeys()
      .then((r) => {
        if (!cancelled) setHasActiveProvider(r.active !== null);
      })
      .catch(() => {
        // Non-critical: if this fails, treat as "has a provider" so we never
        // nag with a banner we're unsure about.
        if (!cancelled) setHasActiveProvider(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const runLookup = useCallback(async () => {
    if (sameJurisdiction || pending) return;
    setPending(true);
    setError(null);
    setKeyBannerDismissed(false);
    try {
      const res = await treaty(from, to, type);
      setResult(res);
      setSubmitted({ from, to, type });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setResult(null);
      setSubmitted(null);
    } finally {
      setPending(false);
    }
  }, [from, to, type, sameJurisdiction, pending]);

  const handleSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void runLookup();
    },
    [runLookup],
  );

  // Swap the two jurisdictions in place (direction matters for withholding).
  const swap = useCallback(() => {
    setFrom(to);
    setTo(from);
  }, [from, to]);

  return (
    <div className="py-12 sm:py-16">
      {/* ---- Hero + lookup form ----------------------------------------- */}
      <section className="mx-auto max-w-3xl text-center">
        <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-app bg-surface-2 px-3.5 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-muted">
          <ArrowLeftRight size={13} strokeWidth={2.5} aria-hidden="true" className="text-primary-2" />
          Cross-border withholding · treaty vs. statutory
        </p>
        <h1 className="font-display text-5xl font-semibold leading-[1.02] tracking-tight text-app sm:text-6xl">
          Treaty withholding lookup
        </h1>
        <p className="mx-auto mt-4 max-w-xl text-readable text-base text-muted">
          The{" "}
          <InlineExplain term="Statutory rate">
            <span className="font-semibold text-app">statutory</span>
          </InlineExplain>{" "}
          rate is the baseline a payer{" "}
          <InlineExplain term="Withholding tax">withholds</InlineExplain> with no treaty. The reduced{" "}
          <InlineExplain term="Treaty rate">
            <span className="font-semibold text-primary-2">treaty</span>
          </InlineExplain>{" "}
          rate comes straight from your{" "}
          <span className="font-semibold text-app">cited sources</span> — never invented.
        </p>

        {/* How to read this — three plain steps so the direction + the two
            rates (statutory vs treaty) aren't confusing. */}
        <div className="mx-auto mt-7 max-w-xl rounded-xl border border-app bg-surface-2/50 px-4 py-3.5 text-left">
          <p className="mb-2 font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-faint">
            How to read this
          </p>
          <ol className="space-y-1.5 text-[13px] leading-relaxed text-muted">
            <li className="flex gap-2">
              <span className="font-mono font-bold text-primary-2">1.</span>
              <span>
                Pick the <span className="font-semibold text-app">direction</span> — who{" "}
                <span className="font-semibold text-app">pays</span> (From) and who{" "}
                <span className="font-semibold text-app">receives</span> (To). Direction matters; use
                the swap button to flip it.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono font-bold text-primary-2">2.</span>
              <span>
                Choose the <span className="font-semibold text-app">payment type</span> — dividends,
                interest, or royalties.
              </span>
            </li>
            <li className="flex gap-2">
              <span className="font-mono font-bold text-primary-2">3.</span>
              <span>
                Read two numbers: the big{" "}
                <span className="font-semibold text-app">statutory rate</span> (the default with no
                treaty) vs. the cited{" "}
                <span className="font-semibold text-primary-2">treaty rate</span> a tax treaty reduces
                it to. If your sources have no treaty figure, it says so — it never guesses.
              </span>
            </li>
          </ol>
        </div>

        <form onSubmit={handleSubmit} className="mt-9 text-left">
          <div className="rounded-2xl border border-app bg-surface p-5 shadow-lg sm:p-6">
            {/* From → To pickers with a swap control between them */}
            <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_auto_1fr]">
              <div>
                <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
                  From (payer country)
                </span>
                <CountrySelect
                  value={from}
                  onChange={setFrom}
                  countries={countryOptions}
                  placeholder="Search payer country…"
                  disabledIsos={[to]}
                />
              </div>

              <div className="flex items-center justify-center sm:pb-1.5">
                <button
                  type="button"
                  onClick={swap}
                  aria-label="Swap payer and recipient countries"
                  title="Swap direction"
                  className="inline-flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-app bg-surface-2 text-muted shadow-sm transition-all duration-200 hover:border-primary/60 hover:text-primary-2 hover:shadow-[0_6px_20px_-12px_rgba(59,107,255,0.6)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
                >
                  <Repeat2 size={18} strokeWidth={2.25} aria-hidden="true" />
                </button>
              </div>

              <div>
                <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
                  To (recipient country)
                </span>
                <CountrySelect
                  value={to}
                  onChange={setTo}
                  countries={countryOptions}
                  placeholder="Search recipient country…"
                  disabledIsos={[from]}
                />
              </div>
            </div>

            {/* Payment-type segmented selector */}
            <fieldset className="mt-5">
              <legend className="mb-2 font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
                Payment type
              </legend>
              <div className="grid grid-cols-3 gap-2">
                {PAYMENT_TYPES.map((pt) => {
                  const active = type === pt.value;
                  const Icon = pt.Icon;
                  return (
                    <button
                      key={pt.value}
                      type="button"
                      onClick={() => setType(pt.value)}
                      aria-pressed={active}
                      className={[
                        "inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm font-semibold transition-all duration-200 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2",
                        active
                          ? "border-primary/60 bg-primary/15 text-primary-2 shadow-[0_6px_20px_-12px_rgba(59,107,255,0.6)]"
                          : "border-app bg-surface-2 text-muted hover:border-primary/40 hover:text-app",
                      ].join(" ")}
                    >
                      <Icon size={15} strokeWidth={2.25} aria-hidden="true" />
                      {pt.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {/* Same-jurisdiction guard + submit */}
            <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              {sameJurisdiction ? (
                <p className="inline-flex items-center gap-2 text-sm text-warn">
                  <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" />
                  Pick two different jurisdictions.
                </p>
              ) : (
                <p className="inline-flex flex-wrap items-center gap-1.5 text-sm text-muted">
                  <span className="font-semibold text-app">{jurisdictionName(from)}</span>
                  <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" className="text-faint" />
                  <span className="font-semibold text-app">{jurisdictionName(to)}</span>
                  <span className="text-faint">·</span>
                  <span className="capitalize">{type}</span>
                </p>
              )}

              <button
                type="submit"
                disabled={sameJurisdiction || pending}
                className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 hover:shadow-[0_10px_30px_-8px_rgba(59,107,255,0.8)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
              >
                {pending ? (
                  <>
                    <Loader2 size={16} strokeWidth={2.5} className="animate-spin" aria-hidden="true" />
                    Looking up…
                  </>
                ) : (
                  <>
                    <ArrowLeftRight size={16} strokeWidth={2.5} aria-hidden="true" />
                    Look up rate
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      </section>

      {/* ---- Results ---------------------------------------------------- */}
      <div className="mx-auto mt-14 max-w-4xl">
        {error && <ErrorPanel message={error} onRetry={() => void runLookup()} />}

        {!error && pending && !result && <LoadingPanel />}

        {!error && result && submitted && (
          <div className="space-y-8">
            {/* Answer first — the statutory → treaty figures. */}
            <HeadlineCard result={result} submitted={submitted} />

            {/* Primary-authority callout — when a primary source (IRS Table 1) backs the
                figure, surface the treaty article + official source: a genuine "Verified". */}
            {result.primary && <PrimaryAuthorityCard primary={result.primary} />}

            {/* Then the caution, so it qualifies the answer rather than delaying it. */}
            {result.manual_review && (
              <div className="animate-rise rounded-xl border border-warn/50 bg-warn/[0.08] p-4 ring-1 ring-warn/20 sm:p-5">
                <div className="flex items-start gap-3">
                  <AlertCircle size={18} className="mt-0.5 shrink-0 text-warn" strokeWidth={2.25} aria-hidden="true" />
                  <div>
                    <p className="font-display text-sm font-semibold text-app">Double-check before relying on this</p>
                    {result.manual_review_reason ? (
                      <p className="mt-1 text-readable text-[13px] text-muted">
                        {result.manual_review_reason}
                      </p>
                    ) : (
                      <p className="mt-1 text-readable text-[13px] text-muted">
                        Summary rate only — the treaty article and the conditions that select the
                        rate (ownership %, holding period,{" "}
                        <InlineExplain term="Limitation on benefits (LOB)">
                          limitation-on-benefits
                        </InlineExplain>
                        ,{" "}
                        <InlineExplain term="Beneficial owner">beneficial ownership</InlineExplain>)
                        are not encoded. Verify against the treaty article before relying on this
                        figure.
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {hasActiveProvider === false &&
              result.mode === "mock" &&
              !keyBannerDismissed && (
                <AddKeyBanner
                  onAddKey={onNavigateToSettings}
                  onDismiss={() => setKeyBannerDismissed(true)}
                />
              )}

            {result.worked_example && <WorkedExampleCard example={result.worked_example} />}

            {result.relevant_forms && result.relevant_forms.length > 0 && (
              <RelevantFormsCard forms={result.relevant_forms} note={result.forms_note} />
            )}

            {result.not_found ? (
              <NotFoundPanel result={result} submitted={submitted} />
            ) : (
              <>
                <CorroborationBanner result={result} />
                <AnswerBlock result={result} />
                {result.claims.length > 0 && <ClaimsSection claims={result.claims} />}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// Primary-authority callout — a genuine "Verified" (primary), with the treaty
// article + official source. Shown only when the backend returns `primary`.
// ===========================================================================

function PrimaryAuthorityCard({ primary }: { primary: PrimaryRecord }) {
  const rate = /^\d/.test(primary.rate) && !primary.rate.includes("%") ? `${primary.rate}%` : primary.rate;
  return (
    <section
      aria-label="Primary authority"
      className="animate-rise rounded-xl border border-verified/45 bg-verified/[0.07] p-4 ring-1 ring-verified/20 sm:p-5"
    >
      <div className="flex items-start gap-3">
        <span className="mt-0.5 inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-verified/30 bg-surface text-verified shadow-sm">
          <Landmark size={18} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 rounded-full bg-verified/15 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-verified ring-1 ring-verified/40">
              <ShieldCheck size={11} strokeWidth={2.75} aria-hidden="true" />
              Verified · primary authority
            </span>
            {primary.article && (
              <span className="font-mono text-[11px] font-semibold text-app">
                Treaty Art. {primary.article}
              </span>
            )}
          </div>
          <p className="mt-2 font-display text-sm font-semibold text-app">
            <InlineExplain term="Primary authority">
              <span>{primary.authority}</span>
            </InlineExplain>
            {primary.rev ? ` (Rev. ${primary.rev})` : ""} — treaty rate {rate}
          </p>
          {primary.condition && (
            <p className="mt-1 text-readable text-[13px] text-muted">{primary.condition}</p>
          )}
          {isHttpUrl(primary.official_url) && (
            <a
              href={primary.official_url}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-primary-2 no-underline transition-colors duration-200 hover:text-primary"
            >
              Official source
              <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </section>
  );
}

// ===========================================================================
// Headline card — direction + STATUTORY baseline (big mono)
// ===========================================================================

function HeadlineCard({
  result,
  submitted,
}: {
  result: TreatyResponse;
  submitted: { from: string; to: string; type: PaymentType };
}) {
  const fromName = result.from || jurisdictionName(submitted.from);
  const toName = result.to || jurisdictionName(submitted.to);
  const typeLabel = result.type || submitted.type;
  const hasStatutory = !!result.statutory_rate && result.statutory_rate.trim() !== "";
  const hasTreaty = !!result.treaty_rate && String(result.treaty_rate).trim() !== "";

  return (
    <div className="animate-rise rounded-2xl border border-app bg-surface p-6 shadow-lg sm:p-8">
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        {/* From → To direction */}
        <div className="min-w-0">
          <p className="mb-2 inline-flex items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
            <Landmark size={13} strokeWidth={2.5} aria-hidden="true" />
            <span className="capitalize">{typeLabel}</span> withholding
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-display text-3xl font-semibold leading-tight tracking-tight text-app sm:text-4xl">
              {fromName}
            </span>
            <ArrowRight
              size={26}
              strokeWidth={2.25}
              aria-hidden="true"
              className="text-primary-2"
            />
            <span className="font-display text-3xl font-semibold leading-tight tracking-tight text-app sm:text-4xl">
              {toName}
            </span>
          </div>
          <p className="mt-2.5 max-w-md text-readable text-sm text-muted">
            Paid <span className="font-semibold text-app">from {fromName}</span> to a recipient in{" "}
            <span className="font-semibold text-app">{toName}</span>.
          </p>
        </div>

        {/* Statutory → Treaty, side by side — the clear answer */}
        <div className="flex shrink-0 items-stretch gap-2.5">
          <div className="rounded-xl border border-app bg-surface-2 px-5 py-4 text-center">
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">Statutory</p>
            <div className="mt-1 font-mono tnum text-4xl font-bold leading-none text-app sm:text-5xl">
              {hasStatutory ? pct(result.statutory_rate) : "—"}
            </div>
            <p className="mt-1.5 text-[10px] uppercase tracking-wider text-muted">non-treaty</p>
          </div>
          <div className="flex items-center text-primary-2" aria-hidden="true">
            <ArrowRight size={22} strokeWidth={2.5} />
          </div>
          <div className={["rounded-xl border px-5 py-4 text-center transition-colors",
            hasTreaty ? "border-verified/40 bg-verified/10 glow-verified" : "border-app bg-surface-2"].join(" ")}>
            <p className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">Treaty</p>
            <div className={["mt-1 font-mono tnum text-4xl font-bold leading-none sm:text-5xl",
              hasTreaty ? "text-verified glow-verified-text" : "text-muted"].join(" ")}>
              {hasTreaty ? pct(result.treaty_rate) : "—"}
            </div>
            <p className="mt-1.5 text-[10px] uppercase tracking-wider text-muted">
              {hasTreaty ? "under treaty" : "not in sources"}
            </p>
          </div>
        </div>
      </div>

      {/* Plain-language one-liner — the easy-to-read answer */}
      <div className="mt-6 flex items-start gap-2.5 border-t border-app/60 pt-5 text-readable text-sm text-muted">
        <ArrowLeftRight size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-primary-2" />
        {hasTreaty ? (
          <p>
            Under the {fromName}–{toName} tax treaty, {fromName} withholds{" "}
            <span className="font-semibold text-verified">{pct(result.treaty_rate)}</span> on {typeLabel} —
            reduced from the <span className="font-semibold text-app">{hasStatutory ? pct(result.statutory_rate) : "—"}</span>{" "}
            statutory rate <span className="font-mono text-[11px] text-faint">[PwC]</span>.
          </p>
        ) : (
          <p>
            No structured treaty {typeLabel} rate for {fromName} → {toName} was found in your sources, so the{" "}
            <span className="font-semibold text-app">statutory baseline</span> shown applies unless a treaty reduces it.
            See the cited detail below.
          </p>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// Corroboration hero (mirrors AskPage)
// ===========================================================================

function CorroborationBanner({ result }: { result: TreatyResponse }) {
  const { corroboration } = result;
  const { verified_claims, total_claims, families_used } = corroboration;

  const hasVerified = verified_claims > 0;
  const hasAnyClaims = total_claims > 0;
  const tone = hasVerified ? "verified" : hasAnyClaims ? "warn" : "slate";

  const toneShell: Record<string, string> = {
    verified: "border-verified/40 bg-verified/[0.06] glow-verified",
    warn: "border-warn/45 bg-warn/[0.07] ring-1 ring-warn/20",
    slate: "border-app bg-slate-500/[0.07] ring-1 ring-slate-500/15",
  };

  const Icon = hasVerified ? ShieldCheck : ShieldAlert;
  const iconColor = hasVerified ? "text-verified" : hasAnyClaims ? "text-warn" : "text-faint";

  const headline = hasVerified
    ? "Corroborated across independent sources"
    : hasAnyClaims
      ? "Single-source — read with caution"
      : "No corroborated figures";

  const subline = hasVerified
    ? `${verified_claims} of ${total_claims} figures agree across 2+ independent secondary sources — not verified against primary law.`
    : hasAnyClaims
      ? "Found in your sources, but no second independent family confirms it yet."
      : "The treaty rate is drawn from supporting text only.";

  return (
    <div
      className={[
        "animate-rise relative overflow-hidden rounded-2xl border p-6 transition-colors duration-200 sm:p-8",
        toneShell[tone],
      ].join(" ")}
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-4">
          <span
            className={[
              "mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border bg-surface",
              hasVerified
                ? "border-verified/40 shadow-[0_0_28px_-6px_rgba(34,197,94,0.6)] [animation:tl-pulse-glow_3.2s_ease-in-out_infinite]"
                : "border-app shadow-sm",
              iconColor,
            ].join(" ")}
          >
            <Icon size={28} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div>
            <h2
              className={[
                "font-display text-[2rem] font-semibold uppercase leading-[1.05] tracking-tight text-app sm:text-4xl",
                hasVerified ? "glow-verified-text" : "",
              ].join(" ")}
            >
              {headline}
            </h2>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-muted">{subline}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
          <div className="flex items-baseline gap-1 font-mono tnum leading-none">
            <span
              className={[
                "text-6xl font-bold sm:text-7xl",
                iconColor,
                hasVerified ? "glow-verified-text" : "",
              ].join(" ")}
            >
              {verified_claims}
            </span>
            <span className="text-3xl font-medium text-faint sm:text-4xl">/{total_claims}</span>
          </div>
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
            figures corroborated
          </span>
        </div>
      </div>

      {families_used.length > 0 && (
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-app/60 pt-5">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
            Sources consulted
          </span>
          {families_used.map((fam) => (
            <SourceChip key={fam} family={fam} />
          ))}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// Prose answer — editorial verdict (rendered like Ask)
// ===========================================================================

function AnswerBlock({ result }: { result: TreatyResponse }) {
  return (
    <section aria-label="Treaty answer" className="animate-rise">
      <div className="rule-verdict pl-5 sm:pl-7">
        <div className="prose-tax text-[1.075rem] text-app">
          {renderAnswer(result.answer, { glossary: true })}
        </div>

        {result.degraded ? (
          <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-danger/45 bg-danger/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-danger">
            <AlertCircle size={13} strokeWidth={2.25} aria-hidden="true" />
            LLM down — deterministic fallback (configured model failed; figures still grounded, prose is not live)
          </div>
        ) : result.mode === "mock" ? (
          <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-accent">
            <FlaskConical size={13} strokeWidth={2.25} aria-hidden="true" />
            Demo mode — add a Gemini key for synthesized answers
          </div>
        ) : null}
      </div>
    </section>
  );
}

// ===========================================================================
// "Add your key" banner — subtle, dismissible. Shown on a mock-mode result when
// the user has no active provider. Additive: the grounded content stays visible.
// ===========================================================================

function AddKeyBanner({
  onAddKey,
  onDismiss,
}: {
  onAddKey?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="animate-rise flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/[0.06] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
          <KeyRound size={15} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <p className="text-[13px] leading-relaxed text-muted">
          <span className="font-semibold text-app">Add your own API key</span> to enable
          AI-written answers. The cited treaty figures stay available either way.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 sm:pl-3">
        {onAddKey && (
          <button
            type="button"
            onClick={onAddKey}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
          >
            <KeyRound size={13} strokeWidth={2.5} aria-hidden="true" />
            Add a key
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="inline-flex cursor-pointer items-center justify-center rounded-lg p-1.5 text-muted transition-colors duration-200 hover:bg-slate-500/10 hover:text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
        >
          <X size={15} strokeWidth={2.25} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// ===========================================================================
// Worked example — grounded treaty-vs-statutory numeric illustration
// ===========================================================================

const CURRENCY_SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** Format an amount with the right currency symbol, e.g. "$50,000" or "SGD 50,000". */
function formatMoney(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOL[currency];
  const n = amount.toLocaleString("en-US");
  return sym ? `${sym}${n}` : `${currency} ${n}`;
}

function WorkedExampleCard({ example }: { example: WorkedExample }) {
  const { rate, base, amount, currency, families, status, narrative, label } = example;
  return (
    <section aria-label="Worked example" className="animate-rise">
      <Card className="overflow-hidden border-accent/30">
        <div className="flex items-center gap-2.5 border-b border-app bg-accent/[0.06] px-5 py-3.5 sm:px-6">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/30 bg-surface text-accent shadow-sm">
            <Calculator size={18} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-semibold leading-none tracking-tight text-app">
              Worked example
            </h3>
            <p className="mt-1 truncate font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              {label}
            </p>
          </div>
          <div className="ml-auto shrink-0">
            <StatusBadge status={status} sourceCount={families.length} />
          </div>
        </div>

        <div className="p-5 sm:p-6">
          <p className="text-[1.04rem] leading-relaxed text-app">{narrative}</p>

          <div className="mt-5 flex flex-wrap items-stretch gap-2.5">
            <MetricCell label="Rate" value={`${rate}%`} />
            <MetricCell label="Base" value={formatMoney(base, currency)} />
            <MetricCell label="Withholding" value={formatMoney(amount, currency)} accent />
          </div>

          {families.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              {families.map((fam) => (
                <SourceChip key={fam} family={fam} />
              ))}
            </div>
          )}
        </div>
      </Card>
    </section>
  );
}

function MetricCell({ label, value, accent = false }: { label: string; value: string; accent?: boolean }) {
  return (
    <div
      className={[
        "min-w-[6.5rem] flex-1 rounded-xl border px-4 py-3 text-center",
        accent ? "border-accent/40 bg-accent/[0.08]" : "border-app bg-surface-2",
      ].join(" ")}
    >
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-faint">
        {label}
      </p>
      <p
        className={[
          "mt-1 font-mono tnum text-2xl font-bold leading-none sm:text-3xl",
          accent ? "text-accent" : "text-app",
        ].join(" ")}
      >
        {value}
      </p>
    </div>
  );
}

// ===========================================================================
// Relevant forms & rules — curated reference data (NOT corroboration-verified)
// ===========================================================================

/** Only allow http(s) links through to an `href` — guards against odd/empty urls. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function RelevantFormsCard({ forms, note }: { forms: FormRule[]; note?: string | null }) {
  const hasNote = typeof note === "string" && note.trim().length > 0;
  return (
    <section aria-label="Relevant forms and rules" className="animate-rise">
      <Card className="overflow-hidden border-primary/25">
        <div className="flex items-center gap-2.5 border-b border-app bg-primary/[0.05] px-5 py-3.5 sm:px-6">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
            <FileText size={18} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-semibold leading-none tracking-tight text-app">
              Relevant forms &amp; rules
            </h3>
            <p className="mt-1 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              Reference · not a verified figure
            </p>
          </div>
          <span className="ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono tnum text-[11px] font-bold text-primary-2">
            {forms.length}
          </span>
        </div>

        {hasNote && (
          <div className="flex items-start gap-2 border-b border-hairline bg-surface-2/50 px-5 py-3 sm:px-6">
            <span className="mt-px inline-flex shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-accent">
              <Sparkle size={9} strokeWidth={2.5} aria-hidden="true" />
              AI
            </span>
            <p className="text-[13px] italic leading-relaxed text-muted">{note}</p>
          </div>
        )}

        <ul className="max-h-[26rem] divide-y divide-[color:var(--hairline)] overflow-y-auto">
          {forms.map((f, i) => (
            <FormRuleRow key={`${f.iso ?? "x"}-${f.code}-${i}`} form={f} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

function FormRuleRow({ form }: { form: FormRule }) {
  const showSecondary = [form.applies_to, form.deadline, form.thresholds].some(
    (s) => typeof s === "string" && s.trim().length > 0,
  );
  return (
    <li className="px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-app bg-surface-2 px-2 py-0.5 font-mono text-[12px] font-bold text-app">
          {form.code}
        </span>
        <span className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold text-app">
          {form.name}
        </span>
        {isHttpUrl(form.official_url) && (
          <a
            href={form.official_url}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted no-underline transition-colors duration-200 hover:text-primary-2 hover:no-underline"
          >
            Official
            <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
          </a>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {form.category && (
          <span className="inline-flex items-center rounded-full border border-hairline bg-surface-2 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-muted">
            {form.category.replace(/-/g, " ")}
          </span>
        )}
        {form.authority && (
          <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/[0.08] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary-2">
            <Landmark size={10} strokeWidth={2.5} aria-hidden="true" />
            {form.authority}
          </span>
        )}
      </div>

      {form.purpose && (
        <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">{form.purpose}</p>
      )}

      {showSecondary && (
        <dl className="mt-2 flex flex-col gap-0.5 text-[12px] leading-relaxed text-faint">
          {form.applies_to && form.applies_to.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Applies to</dt>
              <dd className="min-w-0 text-muted">{form.applies_to}</dd>
            </div>
          )}
          {form.deadline && form.deadline.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Deadline</dt>
              <dd className="min-w-0 text-muted">{form.deadline}</dd>
            </div>
          )}
          {form.thresholds && form.thresholds.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Thresholds</dt>
              <dd className="min-w-0 text-muted">{form.thresholds}</dd>
            </div>
          )}
        </dl>
      )}
    </li>
  );
}

// ===========================================================================
// Claims list (mirrors AskPage)
// ===========================================================================

function ClaimsSection({ claims }: { claims: Claim[] }) {
  return (
    <section aria-label="Corroborated treaty facts" className="animate-rise">
      <div className="flex items-center gap-2.5">
        <span className="inline-flex items-center justify-center text-primary-2">
          <ShieldCheck size={16} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <h3 className="font-display text-xl font-semibold uppercase tracking-tight text-app">
          Treaty rate — cited facts
        </h3>
        <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono tnum text-[11px] font-bold text-primary-2">
          {claims.length}
        </span>
        <span className="ml-1 hidden h-px flex-1 bg-[color:var(--hairline)] sm:block" aria-hidden="true" />
      </div>
      <div className="mt-4 space-y-3">
        {claims.map((claim, i) => (
          <ClaimCard key={`${claim.fact_key}-${i}`} claim={claim} />
        ))}
      </div>
    </section>
  );
}

// Pull a leading numeric/rate value out of the claim text so it can be set as a
// big mono figure. Mirrors the AskPage extractor.
function extractRate(text: string): { value: string; label: string } | null {
  const m = text.match(/(?::\s*|\s)([0-9][0-9.,–—\s–-]*\s*%?)\s*$/);
  if (!m) return null;
  const raw = m[1].trim();
  if (!/[0-9]/.test(raw)) return null;
  const label = text.slice(0, m.index).replace(/[:\s]+$/, "").trim();
  if (!label) return null;
  return { value: raw, label };
}

function ClaimCard({ claim }: { claim: Claim }) {
  const [open, setOpen] = useState(false);
  const citationCount = claim.citations.length;
  const sourceCount = claim.source_families.length;
  const rate = useMemo(() => extractRate(claim.text), [claim.text]);
  const isVerified = claim.status === "verified";

  return (
    <Card className={["overflow-hidden", isVerified ? "border-verified/30" : ""].join(" ")}>
      <div className="p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            {rate ? (
              <>
                <div className="flex items-baseline gap-2.5">
                  <span
                    className={[
                      "font-mono tnum text-4xl font-bold leading-none sm:text-5xl",
                      isVerified ? "text-verified" : "text-app",
                    ].join(" ")}
                  >
                    {rate.value}
                  </span>
                </div>
                <p className="mt-2.5 font-display text-base leading-snug text-muted">{rate.label}</p>
              </>
            ) : (
              <p className="font-display text-lg leading-snug text-app">{claim.text}</p>
            )}
          </div>
          <div className="shrink-0">
            <StatusBadge status={claim.status} sourceCount={sourceCount} primaryBacked={claim.primary_backed} />
          </div>
        </div>

        {claim.source_families.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            {claim.source_families.map((fam) => (
              <SourceChip key={fam} family={fam} />
            ))}
          </div>
        )}

        {citationCount > 0 && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md font-mono text-xs font-semibold uppercase tracking-wide text-primary-2 transition-colors duration-200 hover:text-primary"
            >
              <ChevronDown
                size={15}
                strokeWidth={2.5}
                aria-hidden="true"
                className={["transition-transform duration-200", open ? "rotate-180" : ""].join(" ")}
              />
              {open ? "Hide" : "Show"} {citationCount}{" "}
              {citationCount === 1 ? "citation" : "citations"}
            </button>
          </div>
        )}
      </div>

      {open && citationCount > 0 && (
        <ul className="animate-fade divide-y divide-[color:var(--hairline)] border-t border-app bg-app/50">
          {claim.citations.map((c, i) => (
            <li key={`${c.source_slug}-${i}`} className="p-4 sm:px-6 sm:py-5">
              <div className="flex flex-wrap items-center gap-2">
                <SourceChip family={c.source} />
                {c.value && (
                  <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono tnum text-sm font-bold text-primary-2">
                    {c.value}
                  </span>
                )}
                {isHttpUrl(c.url) && (
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted no-underline transition-colors duration-200 hover:text-primary-2 hover:no-underline"
                  >
                    Open source
                    <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
                  </a>
                )}
              </div>
              {c.locator && <p className="mt-2.5 text-sm font-semibold text-app">{c.locator}</p>}
              {c.snippet && (
                <p className="mt-2 border-l-2 border-primary/40 pl-3 text-sm italic leading-relaxed text-muted">
                  {c.snippet}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ===========================================================================
// States: not-found, error, loading
// ===========================================================================

function NotFoundPanel({
  result,
  submitted,
}: {
  result: TreatyResponse;
  submitted: { from: string; to: string; type: PaymentType };
}) {
  const fromName = result.from || jurisdictionName(submitted.from);
  const toName = result.to || jurisdictionName(submitted.to);
  const typeLabel = result.type || submitted.type;

  return (
    <div className="animate-rise relative overflow-hidden rounded-2xl border border-app bg-slate-500/[0.08] p-6 ring-1 ring-slate-500/15 sm:p-8">
      <div className="flex items-start gap-4">
        <span className="mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-app bg-surface text-faint shadow-sm">
          <SearchX size={28} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-[1.75rem] font-semibold uppercase leading-tight tracking-tight text-app sm:text-3xl">
              No treaty rate in your sources
            </h2>
            <StatusBadge status="not_found" />
          </div>
          <p className="mt-3 max-w-2xl text-readable text-sm text-muted">
            Your vetted knowledge base doesn't carry a cited{" "}
            <span className="capitalize text-app">{typeLabel}</span> treaty rate for{" "}
            <span className="font-semibold text-app">{fromName}</span> →{" "}
            <span className="font-semibold text-app">{toName}</span>. The{" "}
            <span className="font-semibold text-app">statutory baseline above still applies</span>;
            the assistant <span className="font-semibold text-app">did not guess</span> a reduced
            treaty figure. Try another payment type or direction, or check the{" "}
            <span className="font-semibold text-app">Sources</span> tab.
          </p>

          {result.degraded ? (
            <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-danger/45 bg-danger/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-danger">
              <AlertCircle size={13} strokeWidth={2.25} aria-hidden="true" />
              LLM down — deterministic fallback (configured model failed; figures still grounded, prose is not live)
            </div>
          ) : result.mode === "mock" ? (
            <div className="mt-5 inline-flex items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-accent">
              <FlaskConical size={13} strokeWidth={2.25} aria-hidden="true" />
              Demo mode — add a Gemini key for synthesized answers
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="animate-rise rounded-2xl border border-danger/45 bg-danger/[0.08] p-6 ring-1 ring-danger/20 sm:p-8">
      <div className="flex items-start gap-4">
        <span className="mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-danger/40 bg-surface text-danger shadow-sm">
          <AlertCircle size={28} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-[1.75rem] font-semibold uppercase leading-tight tracking-tight text-app sm:text-3xl">
            Something went wrong
          </h2>
          <p className="mt-2 break-words text-sm text-muted">{message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
          >
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}

function LoadingPanel() {
  return (
    <div className="animate-fade flex flex-col items-center justify-center gap-4 rounded-2xl border border-app bg-surface py-20 text-muted shadow-lg">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-primary/30 bg-primary/5 text-primary-2 shadow-[0_0_28px_-8px_rgba(59,107,255,0.6)]">
        <Loader2 size={28} strokeWidth={2.25} className="animate-spin" aria-hidden="true" />
      </span>
      <p className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.14em]">
        <Sparkles size={14} strokeWidth={2.25} aria-hidden="true" />
        Looking up the treaty rate…
      </p>
    </div>
  );
}
