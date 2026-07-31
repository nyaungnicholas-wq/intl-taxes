import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Network,
  ArrowRight,
  ArrowDown,
  X,
  Loader2,
  AlertCircle,
  AlertTriangle,
  ShieldCheck,
  Landmark,
  ExternalLink,
  Play,
  Trophy,
  SearchX,
} from "lucide-react";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import ConfidenceChip from "../components/ConfidenceChip";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  getCountries,
  postStructure,
  JURISDICTIONS,
  type CountryInfo,
  type StructureHop,
  type StructureRoute,
  type StructureResult,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Structure — the holding-structure optimizer. Given a Parent and an operating
// Subsidiary, the engine enumerates dividend-repatriation routes (direct, and
// via one intermediate holdco), scores each by how much of the dividend
// actually reaches the parent after per-hop withholding, and ranks them.
// Every hop rate comes from the KB (tax_rates / irs_treaty_wht) with its source
// on the line; a hop the KB can't price makes the route read "incomplete" —
// never a guessed number. Routes that only work by inserting a conduit holdco
// carry a PPT / treaty-shopping caution.
// -----------------------------------------------------------------------------

// Result types (StructureHop / StructureRoute / StructureResult) live in
// lib/api.ts alongside postStructure — imported above.

// The engine's default holdco candidate set when the user adds none. Shown as a
// hint only — the backend owns the real list.
const SUGGESTED_HOLDCOS = ["NL", "LU", "IE", "SG", "CH"];
const MAX_HOLDCOS = 5;

/** Only allow http(s) links through to an `href` — guards against javascript:,
 *  data:, and other schemes that might appear in source `url` data. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Render a percentage figure compactly: 85 → "85%", 85.75 → "85.75%". */
function pctNum(n: number): string {
  return `${Number(n.toFixed(2))}%`;
}

// -----------------------------------------------------------------------------
// One hop line — the rate, its basis chip, and (always) its source line.
// A number never renders without the source that backs it.
// -----------------------------------------------------------------------------

function HopLine({ hop }: { hop: StructureHop }) {
  const isTreaty = hop.basis.toLowerCase().startsWith("treaty");
  const isStatutory = hop.basis.toLowerCase().startsWith("statutory");
  const missing = hop.rate === null;
  const chip = hop.primary_backed
    ? "border-verified/40 bg-verified/12 text-verified"
    : isTreaty
      ? "border-primary-2/40 bg-primary/10 text-primary-2"
      : isStatutory
        ? "border-warn/40 bg-warn/12 text-warn"
        : "border-app bg-surface-2 text-muted";
  const chipLabel = hop.primary_backed
    ? "Treaty · primary"
    : isTreaty
      ? "Treaty"
      : isStatutory
        ? "Statutory"
        : "Not covered";
  return (
    <li className="rounded-lg border border-hairline bg-surface-2/40 px-3 py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-app">
          {hop.from_name}
          <ArrowRight size={13} strokeWidth={2.5} aria-hidden="true" className="text-faint" />
          {hop.to_name}
          <span className="ml-1 font-mono text-[10px] uppercase tracking-wide text-faint">dividends</span>
        </span>
        <span className="flex items-center gap-2">
          <span className="font-mono text-lg font-bold leading-none text-app tnum">
            {missing ? "—" : pctNum(hop.rate as number)}
          </span>
          <span className={["inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", chip].join(" ")}>
            {hop.primary_backed ? (
              <ShieldCheck size={11} strokeWidth={2.75} aria-hidden="true" />
            ) : (
              <Landmark size={11} strokeWidth={2.5} aria-hidden="true" />
            )}
            {chipLabel}
          </span>
        </span>
      </div>

      {/* The honesty line: the source behind the figure, or an explicit gap. */}
      {missing ? (
        <p className="mt-1.5 text-[12px] leading-relaxed text-warn">
          Not covered — no dividend-WHT figure in the KB for this hop, so the route can&apos;t be fully scored.
        </p>
      ) : (
        <p className="mt-1.5 flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-muted">
          <span className="uppercase tracking-wide text-faint">Source</span>
          <span className="text-app">{hop.source.trim() || hop.basis}</span>
          {isHttpUrl(hop.url) && (
            <a
              href={hop.url}
              target="_blank"
              rel="noopener noreferrer"
              aria-label={`Open source for ${hop.from_name} to ${hop.to_name}`}
              className="text-primary-2"
            >
              <ExternalLink size={11} aria-hidden="true" />
            </a>
          )}
        </p>
      )}

      {hop.note && (
        <p className="mt-1 text-[12px] leading-relaxed text-muted">· {hop.note}</p>
      )}
    </li>
  );
}

// -----------------------------------------------------------------------------
// One ranked route card
// -----------------------------------------------------------------------------

function RouteCard({ route, rank }: { route: StructureRoute; rank: number }) {
  const best = rank === 1;
  const direct = route.path.length === 2;
  const incomplete = route.retention_pct === null;
  return (
    <Card
      className={["p-5", best && !incomplete ? "border-primary/50" : ""].join(" ")}
      style={{ animationDelay: `${(rank - 1) * 40}ms` }}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          {/* Rank + route shape chips */}
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-[11px] font-bold text-faint">#{rank}</span>
            {best && !incomplete && (
              <span className="inline-flex items-center gap-1 rounded-full border border-primary-2/40 bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary-2">
                <Trophy size={11} strokeWidth={2.5} aria-hidden="true" />
                Best route
              </span>
            )}
            <span className="rounded-full border border-app bg-surface-2 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-muted">
              {direct ? "Direct" : "Via holdco"}
            </span>
            <ConfidenceChip confidence={route.confidence} />
          </div>

          {/* The ownership chain, parent-first: US → NL → DE */}
          <div className="mt-2 flex flex-wrap items-center gap-1.5 font-display text-lg font-semibold text-app">
            {route.path_names.map((name, i) => (
              <span key={`${route.path[i]}-${i}`} className="inline-flex items-center gap-1.5">
                {i > 0 && (
                  <ArrowRight size={16} strokeWidth={2.5} aria-hidden="true" className="text-primary-2" />
                )}
                {name}
              </span>
            ))}
          </div>
        </div>

        {/* Retention — the big number, or an explicit "can't score this". */}
        <div className="text-right">
          <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
            Reaches the parent
          </div>
          {incomplete ? (
            <div className="mt-1 inline-flex items-center gap-1.5 rounded-lg border border-warn/40 bg-warn/[0.08] px-2.5 py-1.5 text-[13px] font-semibold text-warn">
              <AlertCircle size={14} strokeWidth={2.25} aria-hidden="true" />
              Incomplete — missing rate data
            </div>
          ) : (
            <>
              <div className="font-mono text-4xl font-bold leading-none text-app tnum">
                {pctNum(route.retention_pct as number)}
              </div>
              {route.leakage_pct !== null && (
                <div className="mt-1 font-mono text-[12px] text-muted tnum">
                  {pctNum(route.leakage_pct)} withholding leakage
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* PPT / conduit caution — qualifies the route before its hop math. */}
      {route.ppt_flag && (
        <div className="mt-4 rounded-xl border border-warn/50 bg-warn/[0.08] p-3.5 ring-1 ring-warn/20">
          <div className="flex items-start gap-2.5">
            <AlertTriangle size={16} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-warn" />
            <div>
              <p className="text-sm font-semibold text-app">
                <InlineExplain term="Principal purpose test (PPT)">PPT</InlineExplain> /{" "}
                <InlineExplain term="Conduit">conduit</InlineExplain> risk
              </p>
              <p className="mt-0.5 text-readable text-[13px] text-muted">
                {route.ppt_reason?.trim() ||
                  "This route's benefit comes from inserting an intermediate holdco. Under the BEPS principal-purpose test, treaty relief can be denied when obtaining it was a principal purpose of the arrangement — substance in the holdco jurisdiction matters."}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Per-hop withholding, in dividend-flow order (sub → parent). */}
      <div className="mt-4">
        <p className="mb-2 flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">
          <ArrowDown size={11} strokeWidth={2.5} aria-hidden="true" />
          Dividend flow · sub → parent
        </p>
        <ul className="space-y-2">
          {route.hops.map((hop, i) => (
            <HopLine key={`${hop.from_iso}-${hop.to_iso}-${i}`} hop={hop} />
          ))}
        </ul>
      </div>

      {(route.notes?.length ?? 0) > 0 && (
        <ul className="mt-3 space-y-1">
          {route.notes!.map((n, i) => (
            <li key={i} className="text-[12px] leading-relaxed text-muted">· {n}</li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function StructurePage() {
  const [parent, setParent] = useState<string>("US");
  const [sub, setSub] = useState<string>("DE");
  const [holdcos, setHoldcos] = useState<string[]>([]);
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [result, setResult] = useState<StructureResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const sameJurisdiction = parent === sub;

  // Load the jurisdiction directory once for the pickers; fall back to the
  // static JURISDICTIONS list so they never hard-depend on the network.
  useEffect(() => {
    let alive = true;
    getCountries()
      .then((rows) => {
        if (alive && rows.length) setCountries(rows);
      })
      .catch(() => {
        /* fall back to JURISDICTIONS below */
      });
    return () => {
      alive = false;
    };
  }, []);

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

  const nameOf = useCallback(
    (iso: string) =>
      countryOptions.find((c) => c.iso2.toUpperCase() === iso.toUpperCase())?.name ?? iso,
    [countryOptions],
  );

  const addHoldco = useCallback((iso2: string) => {
    setHoldcos((prev) =>
      prev.includes(iso2) || prev.length >= MAX_HOLDCOS ? prev : [...prev, iso2],
    );
  }, []);
  const removeHoldco = useCallback((iso2: string) => {
    setHoldcos((prev) => prev.filter((h) => h !== iso2));
  }, []);

  // ---- Register this page with the AI assistant --------------------------
  const summary = useMemo(() => {
    const picks = holdcos.length ? holdcos.join(", ") : "suggested set";
    const base = `Holding-structure optimizer: ${nameOf(parent)} parent, ${nameOf(sub)} subsidiary, holdco candidates: ${picks}.`;
    if (!result) return `${base} Not analyzed yet.`;
    const bestRoute = result.routes[0];
    const best = bestRoute
      ? `best route ${bestRoute.path.join(" → ")} retains ${
          bestRoute.retention_pct === null ? "— (incomplete)" : pctNum(bestRoute.retention_pct)
        }`
      : "no scorable routes";
    return `${base} Analyzed ${result.routes.length} routes; ${best}.`;
  }, [parent, sub, holdcos, result, nameOf]);

  usePageAssistant({
    page: "structure",
    title: "Holding-structure optimizer",
    summary,
    data: {
      parent,
      sub,
      holdcos,
      analyzed: !!result,
      routes: (result?.routes ?? []).map((r) => ({
        path: r.path.join("→"),
        retention: r.retention_pct,
        ppt: r.ppt_flag,
      })),
    },
  });

  const run = useCallback(async () => {
    if (sameJurisdiction || loading) return;
    setLoading(true);
    setError(null);
    try {
      setResult(
        await postStructure({
          parent,
          sub,
          ...(holdcos.length ? { holdcos } : {}),
        }),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [parent, sub, holdcos, sameJurisdiction, loading]);

  return (
    <section className="py-10">
      <header className="animate-rise">
        <div className="flex items-center gap-2.5">
          <Network size={22} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">Rank, don&apos;t guess</span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          Holding-structure optimizer
        </h1>
        <p className="prose-tax mt-4 text-[15px] text-muted">
          Rank holding routes by dividend{" "}
          <InlineExplain term="Repatriation">repatriation</InlineExplain> leakage — grounded in KB
          rates. Pick the parent and the operating subsidiary; the engine scores the direct route and
          every route via one intermediate{" "}
          <InlineExplain term="Holding company">holdco</InlineExplain>, pricing each hop from your
          cited sources. A hop the KB can&apos;t price makes the route read{" "}
          <span className="font-semibold text-app">incomplete</span> — a rate is never invented.
        </p>
      </header>

      {/* ---- Builder ------------------------------------------------------ */}
      <div className="mt-7 rounded-2xl border border-app bg-surface p-5 shadow-lg sm:p-6">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
              Parent (ultimate owner)
            </span>
            <CountrySelect
              value={parent}
              onChange={setParent}
              countries={countryOptions}
              placeholder="Search parent country…"
              disabledIsos={[sub, ...holdcos]}
            />
          </div>
          <div>
            <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
              Subsidiary (pays the dividend)
            </span>
            <CountrySelect
              value={sub}
              onChange={setSub}
              countries={countryOptions}
              placeholder="Search subsidiary country…"
              disabledIsos={[parent, ...holdcos]}
            />
          </div>
        </div>

        {/* Optional holdco candidates — empty means the engine's suggested set. */}
        <div className="mt-5">
          <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
            Holdco candidates (optional)
          </span>
          <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[minmax(0,20rem)_1fr]">
            <CountrySelect
              value=""
              onChange={addHoldco}
              countries={countryOptions}
              placeholder={
                holdcos.length >= MAX_HOLDCOS
                  ? `Max ${MAX_HOLDCOS} holdcos`
                  : "Add a holdco jurisdiction…"
              }
              disabledIsos={[parent, sub, ...holdcos]}
            />
            <div className="flex min-h-10 flex-wrap items-center gap-1.5">
              {holdcos.length === 0 ? (
                <p className="text-[13px] text-muted">
                  None added — the engine evaluates its suggested candidate set (
                  <span className="font-mono text-[12px] text-app">{SUGGESTED_HOLDCOS.join(", ")}</span>
                  ) plus the direct route.
                </p>
              ) : (
                holdcos.map((iso) => (
                  <span
                    key={iso}
                    className="inline-flex items-center gap-1.5 rounded-md border border-app bg-surface-2 px-2 py-1 text-[13px] font-semibold text-app"
                  >
                    {nameOf(iso)}
                    <span className="font-mono text-[10px] font-bold uppercase text-faint">{iso}</span>
                    <button
                      type="button"
                      onClick={() => removeHoldco(iso)}
                      aria-label={`Remove ${nameOf(iso)} from holdco candidates`}
                      className="cursor-pointer rounded text-faint transition-colors hover:text-danger"
                    >
                      <X size={13} strokeWidth={2.5} aria-hidden="true" />
                    </button>
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Same-jurisdiction guard + submit */}
        <div className="mt-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          {sameJurisdiction ? (
            <p className="inline-flex items-center gap-2 text-sm text-warn">
              <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" />
              Pick two different jurisdictions.
            </p>
          ) : (
            <p className="inline-flex flex-wrap items-center gap-1.5 text-sm text-muted">
              <span className="font-semibold text-app">{nameOf(parent)}</span>
              <span className="text-faint">owns</span>
              <span className="font-semibold text-app">{nameOf(sub)}</span>
              <span className="text-faint">·</span>
              <span>dividend repatriation</span>
            </p>
          )}
          <button
            type="button"
            onClick={() => void run()}
            disabled={sameJurisdiction || loading}
            className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 hover:shadow-[0_10px_30px_-8px_rgba(59,107,255,0.8)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
          >
            {loading ? (
              <Loader2 size={15} strokeWidth={2.5} className="animate-spin" aria-hidden="true" />
            ) : (
              <Play size={15} strokeWidth={2.5} aria-hidden="true" />
            )}
            {loading ? "Analyzing…" : "Analyze routes"}
          </button>
        </div>
      </div>

      {/* ---- Results ------------------------------------------------------ */}
      {error && (
        <Card className="mt-6 flex items-start gap-3 border-danger/40 p-4">
          <AlertCircle size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <span className="break-words text-sm text-muted">{error}</span>
        </Card>
      )}

      {result && !error && (
        <div className="mt-7 space-y-4">
          {result.routes.length === 0 ? (
            <Card className="flex items-start gap-3 p-5">
              <SearchX size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
              <div>
                <p className="font-display text-base font-semibold text-app">
                  Not covered for this corridor
                </p>
                <p className="mt-1 text-readable text-[13px] text-muted">
                  The KB has no dividend-withholding figures to price any{" "}
                  {result.sub_name} → {result.parent_name} route. Nothing is ranked — a route without
                  data is never scored on a guess.
                </p>
              </div>
            </Card>
          ) : (
            <>
              <p className="text-[13px] text-muted">
                <span className="font-semibold text-app">{result.routes.length}</span> route
                {result.routes.length === 1 ? "" : "s"} ranked for{" "}
                <span className="font-semibold text-app">{result.parent_name}</span> ←{" "}
                <span className="font-semibold text-app">{result.sub_name}</span> dividends
                {result.holdcos_considered.length > 0 && (
                  <>
                    {" "}· holdcos considered:{" "}
                    <span className="font-mono text-[12px] text-app">
                      {result.holdcos_considered.join(", ")}
                    </span>
                  </>
                )}
              </p>
              {result.routes.map((route, i) => (
                <RouteCard key={route.path.join("-")} route={route} rank={i + 1} />
              ))}
            </>
          )}

          {result.disclaimer && (
            <p className="measure text-xs leading-relaxed text-faint">{result.disclaimer}</p>
          )}
          <p className="measure text-xs leading-relaxed text-faint">
            Grounded in your sources — not tax advice. Treaty eligibility (Limitation-on-Benefits,
            beneficial ownership, ownership thresholds, holding periods) and participation exemptions
            are not encoded; confirm against the treaty article before relying on any figure.
          </p>
        </div>
      )}
    </section>
  );
}
