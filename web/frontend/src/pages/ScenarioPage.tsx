import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Workflow,
  ArrowRight,
  Plus,
  X,
  Loader2,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  Landmark,
  ExternalLink,
  Play,
  FileText,
  Copy,
  Check,
  Sparkles,
} from "lucide-react";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  scenario,
  getCountries,
  type CountryInfo,
  type ScenarioFlow,
  type ScenarioResponse,
  type ScenarioLeg,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Scenario — multi-hop cross-border reasoning. The user builds a chain of
// payments through a structure; the engine resolves each leg (statutory vs
// PRIMARY treaty), cascades the money, totals the leakage, and flags conduit /
// treaty-shopping risk — all cited. This is the "compose facts, not look them
// up" layer: the thing a search engine can't do.
// -----------------------------------------------------------------------------

const TYPES = ["dividends", "interest", "royalties"] as const;

/** Only allow http(s) links through to an `href` — guards against javascript:,
 *  data:, and other schemes that might appear in citation `url` data. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

const DEFAULT_FLOWS: ScenarioFlow[] = [
  { from_iso: "US", to_iso: "NL", type: "dividends", amount: 1000000 },
  { from_iso: "NL", to_iso: "IE", type: "dividends", amount: null },
];

function money(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—";
  return n.toLocaleString(undefined, { maximumFractionDigits: 0 });
}

// -----------------------------------------------------------------------------
// One editable leg row
// -----------------------------------------------------------------------------

function FlowRow({
  flow,
  index,
  canRemove,
  countries,
  onChange,
  onRemove,
}: {
  flow: ScenarioFlow;
  index: number;
  canRemove: boolean;
  countries: CountryInfo[];
  onChange: (i: number, patch: Partial<ScenarioFlow>) => void;
  onRemove: (i: number) => void;
}) {
  const sel =
    "cursor-pointer rounded-lg border border-app bg-surface-2 px-2.5 py-2 text-sm font-semibold text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2";
  return (
    <div className="flex flex-wrap items-end gap-2 rounded-xl border border-app bg-surface/60 p-3">
      <span className="font-mono text-[11px] font-bold text-faint">#{index + 1}</span>
      <div className="w-52">
        <label id={`flow-${index}-from-label`} className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">From</label>
        <CountrySelect
          value={flow.from_iso}
          onChange={(iso2) => onChange(index, { from_iso: iso2 })}
          countries={countries}
          placeholder="Select country…"
        />
      </div>
      <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" className="mb-2.5 text-primary-2" />
      <div className="w-52">
        <label id={`flow-${index}-to-label`} className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">To</label>
        <CountrySelect
          value={flow.to_iso}
          onChange={(iso2) => onChange(index, { to_iso: iso2 })}
          countries={countries}
          placeholder="Select country…"
        />
      </div>
      <div>
        <label htmlFor={`flow-${index}-type`} className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">Payment</label>
        <select id={`flow-${index}-type`} className={sel} value={flow.type} onChange={(e) => onChange(index, { type: e.target.value as ScenarioFlow["type"] })}>
          {TYPES.map((t) => (
            <option key={t} value={t}>{t}</option>
          ))}
        </select>
      </div>
      <div>
        <label className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">
          Amount {index > 0 ? "(blank = carry over)" : ""}
        </label>
        <input
          type="number"
          min={0}
          value={flow.amount ?? ""}
          onChange={(e) => onChange(index, { amount: e.target.value === "" ? null : Number(e.target.value) })}
          placeholder="e.g. 1000000"
          className="w-36 rounded-lg border border-app bg-surface-2 px-2.5 py-2 font-mono text-sm text-app tnum placeholder:text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
        />
      </div>
      {canRemove && (
        <button
          type="button"
          onClick={() => onRemove(index)}
          aria-label={`Remove leg ${index + 1}`}
          className="mb-1 inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-app text-faint hover:border-danger/50 hover:bg-danger/10 hover:text-danger"
        >
          <X size={14} strokeWidth={2.5} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// One resolved leg (result)
// -----------------------------------------------------------------------------

function LegCard({ leg, index }: { leg: ScenarioLeg; index: number }) {
  const isTreaty = leg.basis.startsWith("treaty");
  const isStatutory = leg.basis.startsWith("statutory");
  const isPrimary = leg.primary_backed;
  const chip = isPrimary
    ? "border-verified/40 bg-verified/12 text-verified"
    : isTreaty
      ? "border-primary-2/40 bg-primary/10 text-primary-2"
      : isStatutory
        ? "border-warn/40 bg-warn/12 text-warn"
        : "border-app bg-surface-2 text-muted";
  const chipLabel = isPrimary ? "Treaty · primary" : isTreaty ? "Treaty · PwC" : isStatutory ? "Statutory" : "N/A";
  return (
    <Card className="p-4" style={{ animationDelay: `${index * 40}ms` }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 font-display text-base font-semibold text-app">
          {leg.from_name}
          <ArrowRight size={15} strokeWidth={2.5} aria-hidden="true" className="text-primary-2" />
          {leg.to_name}
          <span className="ml-1 font-mono text-[11px] uppercase tracking-wide text-faint">{leg.type}</span>
        </div>
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-3xl font-bold leading-none text-app tnum">
            {leg.applicable_rate === null ? "—" : `${leg.applicable_rate}%`}
          </span>
          <span className={["inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", chip].join(" ")}>
            {isPrimary ? <ShieldCheck size={11} strokeWidth={2.75} /> : <Landmark size={11} strokeWidth={2.5} />}
            {chipLabel}
          </span>
        </div>
      </div>

      {leg.tax !== undefined && (
        <div className="mt-2 flex flex-wrap gap-x-6 gap-y-1 font-mono text-[13px] text-muted tnum">
          <span>on <span className="text-app">{money(leg.amount)}</span></span>
          <span>→ withhold <span className="font-bold text-app">{money(leg.tax)}</span></span>
        </div>
      )}

      {leg.notes.length > 0 && (
        <ul className="mt-2 space-y-1">
          {leg.notes.map((n, i) => (
            <li key={i} className="text-[12px] leading-relaxed text-muted">· {n}</li>
          ))}
        </ul>
      )}

      {leg.citations.length > 0 && (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-hairline pt-2.5">
          {leg.citations.map((c, i) => (
            <span key={i} className="inline-flex items-center gap-1 rounded-md border border-app bg-surface-2 px-2 py-0.5 font-mono text-[10px] text-muted">
              <span className="font-semibold text-app">{c.source}</span>
              {c.locator && <span className="text-faint">· {c.locator}</span>}
              {isHttpUrl(c.url) && <a href={c.url} target="_blank" rel="noopener noreferrer" className="text-primary-2"><ExternalLink size={10} /></a>}
            </span>
          ))}
        </div>
      )}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function ScenarioPage() {
  const [flows, setFlows] = useState<ScenarioFlow[]>(DEFAULT_FLOWS);
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [result, setResult] = useState<ScenarioResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Load the jurisdiction directory once, for every leg's searchable picker.
  useEffect(() => {
    let alive = true;
    getCountries()
      .then((cs) => {
        if (alive) setCountries(cs);
      })
      .catch(() => {
        /* Non-fatal: pickers stay empty; the rest of the page still works. */
      });
    return () => {
      alive = false;
    };
  }, []);

  const patch = useCallback((i: number, p: Partial<ScenarioFlow>) => {
    setFlows((prev) => prev.map((f, idx) => (idx === i ? { ...f, ...p } : f)));
  }, []);
  const addLeg = useCallback(() => {
    setFlows((prev) => {
      const last = prev[prev.length - 1];
      return [...prev, { from_iso: last ? last.to_iso : "US", to_iso: "IE", type: "dividends", amount: null }];
    });
  }, []);
  const removeLeg = useCallback((i: number) => setFlows((prev) => prev.filter((_, idx) => idx !== i)), []);

  // Describe the current structure + result for the Copilot. Kept small and
  // stable (stringified into the effect key by usePageAssistant); guards against
  // a not-yet-run result. Flows are always defined (seeded from DEFAULT_FLOWS).
  const summary = useMemo(() => {
    const chain = (flows ?? [])
      .map((f) => `${f.from_iso}→${f.to_iso} (${f.type})`)
      .join(", ");
    const base = `Structure analyzer: a ${(flows ?? []).length}-leg cross-border payment chain — ${chain || "no legs yet"}.`;
    if (!result) return `${base} Not analyzed yet.`;
    const risks = (result.risks ?? []).map((r) => r.kind).join(", ") || "none";
    return (
      `${base} Analyzed: total withholding ${money(result.total_tax)}, ` +
      `effective rate ${result.effective_rate === null ? "—" : `${result.effective_rate}%`}, ` +
      `${result.corroboration.primary_backed_legs}/${result.corroboration.total_legs} legs primary-cited. ` +
      `Flagged risks: ${risks}.`
    );
  }, [flows, result]);

  usePageAssistant({
    page: "scenario",
    title: "Structure analyzer",
    summary,
    data: {
      legs: (flows ?? []).map((f) => ({
        from: f.from_iso,
        to: f.to_iso,
        type: f.type,
        amount: f.amount,
      })),
      analyzed: !!result,
      totalTax: result?.total_tax ?? null,
      effectiveRate: result?.effective_rate ?? null,
      primaryBackedLegs: result?.corroboration.primary_backed_legs ?? null,
      totalLegs: result?.corroboration.total_legs ?? null,
      risks: (result?.risks ?? []).map((r) => ({ kind: r.kind, where: r.where })),
    },
  });

  const run = useCallback(async () => {
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      setResult(await scenario(flows));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [flows, loading]);

  return (
    <section className="py-10">
      <header className="animate-rise">
        <div className="flex items-center gap-2.5">
          <Workflow size={22} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">Reason, don&apos;t look up</span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">Structure analyzer</h1>
        <p className="prose-tax mt-4 text-[15px] text-muted">
          Build a chain of cross-border payments through a multi-entity{" "}
          <InlineExplain term="Holding company">holding-company</InlineExplain> structure. TaxLens resolves{" "}
          <span className="font-semibold text-app">each leg</span> — statutory rate vs the reduced{" "}
          <InlineExplain term="Tax treaty">
            <span className="font-semibold text-app">treaty</span>
          </InlineExplain>{" "}
          rate from primary authority — cascades the money, totals the withholding, and flags{" "}
          <InlineExplain term="Conduit">
            <span className="font-semibold text-app">conduit</span>
          </InlineExplain>{" "}
          /{" "}
          <InlineExplain term="Treaty shopping">
            <span className="font-semibold text-app">treaty-shopping</span>
          </InlineExplain>{" "}
          risk. Every figure is cited; a treaty rate that isn&apos;t in your sources is never guessed.
        </p>
      </header>

      {/* Builder */}
      <div className="mt-7 space-y-2">
        {flows.map((f, i) => (
          <FlowRow key={i} flow={f} index={i} canRemove={flows.length > 1} countries={countries} onChange={patch} onRemove={removeLeg} />
        ))}
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={addLeg}
          disabled={flows.length >= 8}
          className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5 text-sm font-semibold text-muted transition-colors hover:border-primary-2/50 hover:text-app disabled:opacity-50"
        >
          <Plus size={14} strokeWidth={2.5} aria-hidden="true" /> Add leg
        </button>
        <button
          type="button"
          onClick={() => void run()}
          disabled={loading}
          className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-primary bg-primary px-4 py-1.5 text-sm font-semibold text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)] transition-colors hover:bg-primary-2 disabled:opacity-60"
        >
          {loading ? <Loader2 size={15} strokeWidth={2.5} className="animate-spin" aria-hidden="true" /> : <Play size={15} strokeWidth={2.5} aria-hidden="true" />}
          {loading ? "Analyzing…" : "Analyze structure"}
        </button>
      </div>

      {/* Results */}
      {error && (
        <Card className="mt-6 flex items-start gap-3 border-danger/40 p-4">
          <AlertCircle size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <span className="break-words text-sm text-muted">{error}</span>
        </Card>
      )}

      {result && !error && (
        <div className="mt-7 space-y-5">
          {/* Totals strip */}
          {result.total_tax !== null && (
            <Card className="flex flex-wrap items-end gap-x-10 gap-y-4 p-5">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                  <InlineExplain term="Withholding tax">Total withholding</InlineExplain>
                </div>
                <div className="font-mono text-4xl font-bold leading-none text-app tnum">{money(result.total_tax)}</div>
              </div>
              {result.effective_rate !== null && (
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                    <InlineExplain term="Effective tax rate">Effective rate</InlineExplain>
                  </div>
                  <div className="font-mono text-4xl font-bold leading-none text-app tnum">{result.effective_rate}%</div>
                </div>
              )}
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">Primary-cited legs</div>
                <div className="font-mono text-4xl font-bold leading-none text-app tnum">
                  {result.corroboration.primary_backed_legs}/{result.corroboration.total_legs}
                </div>
              </div>
            </Card>
          )}

          {/* Legs */}
          <div className="space-y-3">
            {result.legs.map((leg, i) => (
              <LegCard key={i} leg={leg} index={i} />
            ))}
          </div>

          {/* Risks */}
          {result.risks.length > 0 && (
            <Card className="border-warn/40 p-5">
              <h3 className="flex flex-wrap items-center gap-2 font-display text-lg font-semibold text-app">
                <AlertTriangle size={18} strokeWidth={2.25} aria-hidden="true" className="text-warn" />
                Risk &amp; caveats
                <InlineExplain term="Participation exemption">
                  <span className="rounded-full border border-app bg-surface-2 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
                    participation exemption?
                  </span>
                </InlineExplain>
              </h3>
              <ul className="mt-3 space-y-3 text-readable">
                {result.risks.map((r, i) => (
                  <li key={i} className="flex items-start gap-2.5 text-sm leading-relaxed text-muted">
                    <span className={["mt-1 h-2 w-2 shrink-0 rounded-full", r.kind === "conduit" ? "bg-danger" : "bg-warn"].join(" ")} />
                    <span>
                      <span className="font-semibold uppercase tracking-wide text-app">{r.kind}</span>
                      {r.where ? ` · ${r.where}` : ""} — {r.detail}
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {/* AI-polished partner brief (BYOK) — grounded to the computed brief only. */}
          {result.brief_ai && (
            <Card className="overflow-hidden p-0">
              <div className="flex items-center gap-2 border-b border-app bg-primary/[0.06] px-4 py-2.5">
                <Sparkles size={16} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
                <h3 className="font-display text-base font-semibold text-app">Partner brief</h3>
                <span className="rounded-full border border-primary-2/40 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary-2">
                  AI · grounded
                </span>
              </div>
              <div className="prose-tax whitespace-pre-wrap px-5 py-4 text-[14px] text-app">
                {result.brief_ai}
              </div>
            </Card>
          )}

          {/* Client-ready brief — the deterministic "answer becomes a deliverable" layer. */}
          {result.brief && (
            <Card className="overflow-hidden p-0">
              <div className="flex items-center justify-between gap-2 border-b border-app bg-surface-2/50 px-4 py-2.5">
                <h3 className="flex items-center gap-2 font-display text-base font-semibold text-app">
                  <FileText size={16} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
                  {result.brief_ai ? "Computed brief" : "Client brief"}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(result.brief).then(() => {
                      setCopied(true);
                      window.setTimeout(() => setCopied(false), 1600);
                    });
                  }}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-app bg-surface px-2.5 py-1 text-[12px] font-semibold text-muted transition-colors hover:border-primary-2/50 hover:text-app"
                >
                  {copied ? <Check size={13} strokeWidth={2.75} className="text-verified" aria-hidden="true" /> : <Copy size={13} strokeWidth={2.5} aria-hidden="true" />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <pre className="max-h-96 overflow-auto whitespace-pre-wrap px-4 py-3 font-mono text-[12px] leading-relaxed text-app">
                {result.brief}
              </pre>
            </Card>
          )}

          <p className="measure text-xs leading-relaxed text-faint">
            Grounded in your sources — not tax advice. Treaty eligibility (Limitation-on-Benefits, beneficial
            ownership, holding periods) is not encoded; confirm against the treaty article before relying on any figure.
          </p>
        </div>
      )}
    </section>
  );
}
