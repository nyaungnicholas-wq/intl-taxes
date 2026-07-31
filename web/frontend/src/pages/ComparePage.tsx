import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Columns,
  ShieldCheck,
  AlertTriangle,
  AlertCircle,
  Loader2,
  RotateCcw,
  Plus,
  X,
} from "lucide-react";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import SourceChip from "../components/SourceChip";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  compare,
  getCountries,
  JURISDICTIONS,
  type CompareCountry,
  type CompareFact,
  type CountryInfo,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Compare — side-by-side jurisdiction comparison.
//
// A multi-select of the 8 well-covered jurisdictions (pick 2–4). On change we
// call compare(selectedIsos) and render a dense terminal-style table:
//   rows    = the six fact keys (using each fact's `label` for the row title)
//   columns = the selected countries
// Each cell shows the value (big mono) + a verified/single badge + family chips.
// Empty cells render an em-dash. Row hover, plus loading / empty / error states.
// -----------------------------------------------------------------------------

// Canonical row order + a tight column label for the dense header rail. The
// human label still comes from the API's `facts[].label` per the brief; these
// shorthands keep the row rail readable in the terminal aesthetic.
// The full catalog of comparable measures. Each maps to a fact key the backend's
// structured_facts()/norm_factkey() can emit (see retrieval.py); /api/compare
// returns all of them per country, and the user picks which to show as rows from
// the in-page toolbar. To offer a brand-new measure type, add it here AND teach
// the backend to emit the key — the picker, grid, badges and citations then light
// up automatically.
interface Measure {
  key: string;
  short: string;
  label: string;
}

const MEASURE_CATALOG: Measure[] = [
  { key: "CIT", short: "CIT", label: "Corporate income tax (CIT) rate" },
  { key: "PIT_top", short: "PIT · top", label: "Top personal income tax rate" },
  { key: "VAT_GST", short: "VAT / GST", label: "VAT / GST standard rate" },
  { key: "CGT", short: "CGT", label: "Capital gains tax rate" },
  { key: "TAX_WEDGE", short: "Tax wedge", label: "Tax wedge (income tax + social security, % of labour cost)" },
  { key: "SSC", short: "Social security", label: "Social security contributions (employer + employee)" },
  { key: "WHT_dividends", short: "WHT · dividends", label: "Withholding tax on dividends (non-treaty)" },
  { key: "WHT_interest", short: "WHT · interest", label: "Withholding tax on interest (non-treaty)" },
  { key: "WHT_royalties", short: "WHT · royalties", label: "Withholding tax on royalties (non-treaty)" },
];

// Fallback row titles (used only if the API never returns a label for a key —
// e.g. every selected country is missing that fact). Derived from the catalog.
const FALLBACK_LABELS: Record<string, string> = Object.fromEntries(
  MEASURE_CATALOG.map((m) => [m.key, m.label]),
);

// Which measures show by default; the rest are addable from the toolbar. The
// user's choice is remembered in localStorage under this key.
const DEFAULT_MEASURE_KEYS = ["CIT", "PIT_top", "VAT_GST", "CGT"];
const MEASURES_LS_KEY = "taxlens-compare-measures";

const MIN_PICKS = 2;
const MAX_PICKS = 4;
const DEFAULT_ISOS = ["US", "IE", "DE"];

// -----------------------------------------------------------------------------
// Cell — one fact for one country: big mono value + verified/single badge +
// family chips. Empty (missing) facts render a muted em-dash.
// -----------------------------------------------------------------------------

// Append "%" to a clean numeric rate so "12.5" reads "12.5%". Leaves values that
// already carry a "%" alone, and anything with no digit (e.g. "exempt") untouched.
function formatRate(value: string): string {
  if (!value || value.includes("%")) return value;
  return /\d/.test(value) ? `${value}%` : value;
}

function FactCell({ fact }: { fact: CompareFact | undefined }) {
  if (!fact || !fact.value) {
    return (
      <div className="flex h-full min-h-[5.5rem] flex-col items-start justify-center px-4 py-3.5">
        <span
          className="font-mono text-2xl font-semibold text-faint tnum"
          aria-label="No data"
          title="Not in your sources for this jurisdiction"
        >
          —
        </span>
      </div>
    );
  }

  const verified = fact.verified;
  const n = fact.families.length || 1;

  return (
    <div className="flex h-full min-h-[5.5rem] flex-col items-start justify-center gap-2 px-4 py-3.5">
      {/* Value — the typographic hero (now reads as a percentage) */}
      <span className="font-mono text-2xl font-semibold leading-none text-app tnum" title={fact.value}>
        {formatRate(fact.value)}
      </span>

      {/* Corroboration micro-badge — a concrete source count, not jargon */}
      <span
        className={[
          "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
          "text-[10px] font-semibold tracking-wide whitespace-nowrap",
          verified
            ? "bg-verified/15 text-verified ring-1 ring-verified/40 dark:shadow-[0_0_14px_-6px_rgba(34,197,94,0.55)]"
            : "bg-warn/15 text-warn ring-1 ring-warn/40",
        ].join(" ")}
        title={
          verified
            ? `${n} independent sources agree on this figure`
            : "Only one source reports this figure — read with caution"
        }
      >
        {verified ? (
          <ShieldCheck size={11} strokeWidth={2.75} aria-hidden="true" />
        ) : (
          <AlertTriangle size={11} strokeWidth={2.75} aria-hidden="true" />
        )}
        {verified ? `${n} sources` : "1 source"}
      </span>

      {/* Source-family chips */}
      {fact.families.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {fact.families.map((fam) => (
            <SourceChip key={fam} family={fam} />
          ))}
        </div>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Jurisdiction picker — a SEARCHABLE combobox (shared <CountrySelect>) to add a
// country, plus removable chips for the current picks. Enforces the 2–4 range:
// the combobox is disabled at the ceiling, chips can't be removed below the floor.
// -----------------------------------------------------------------------------

function JurisdictionPicker({
  selected,
  countries,
  nameFor,
  onAdd,
  onRemove,
  disabled,
}: {
  selected: string[];
  /** Directory to search (already filtered to has_rates by the caller). */
  countries: CountryInfo[];
  /** Resolve an ISO-2 to its display name (falls back to the ISO). */
  nameFor: (iso: string) => string;
  onAdd: (iso: string) => void;
  onRemove: (iso: string) => void;
  disabled?: boolean;
}) {
  const atMax = selected.length >= MAX_PICKS;
  const atMin = selected.length <= MIN_PICKS;

  return (
    <div>
      {/* Selected picks — removable chips (removal held at the 2-country floor). */}
      <div
        role="group"
        aria-label={`Selected jurisdictions (${selected.length})`}
        className="mb-3 flex flex-wrap gap-2"
      >
        {selected.length === 0 && (
          <span className="text-sm text-muted">No jurisdictions selected yet.</span>
        )}
        {selected.map((iso) => (
          <span
            key={iso}
            className="group inline-flex items-center gap-2 rounded-lg border border-primary bg-primary px-3 py-1.5 text-sm font-semibold text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]"
          >
            <span className="font-mono text-[11px] font-bold tracking-wide">{iso}</span>
            <span className="hidden sm:inline">{nameFor(iso)}</span>
            <button
              type="button"
              onClick={() => onRemove(iso)}
              disabled={disabled || atMin}
              title={
                atMin
                  ? `Keep at least ${MIN_PICKS} selected`
                  : `Remove ${nameFor(iso)}`
              }
              aria-label={`Remove ${nameFor(iso)} from the comparison`}
              className={[
                "inline-flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded",
                "text-white/80 transition-colors duration-150 hover:bg-white/20 hover:text-white",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70",
                "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-transparent",
              ].join(" ")}
            >
              <X size={12} strokeWidth={3} aria-hidden="true" />
            </button>
          </span>
        ))}
      </div>

      {/* Add-a-country — searchable combobox (type to filter by name or ISO). */}
      <div className="max-w-xs">
        <CountrySelect
          value=""
          onChange={(iso) => onAdd(iso)}
          countries={countries}
          placeholder={
            atMax ? `Pick up to ${MAX_PICKS}` : "Search to add a jurisdiction…"
          }
          disabledIsos={atMax ? countries.map((c) => c.iso2) : selected}
        />
        <p className="mt-1.5 text-[12px] text-muted">
          {atMax
            ? `You've picked the maximum of ${MAX_PICKS}. Remove one to swap.`
            : `Pick ${MIN_PICKS}–${MAX_PICKS} jurisdictions to compare.`}
        </p>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Loading skeleton — mirrors the grid so the swap is calm.
// -----------------------------------------------------------------------------

function TableSkeleton({ cols, rows }: { cols: number; rows: number }) {
  const safeCols = Math.max(MIN_PICKS, Math.min(MAX_PICKS, cols));
  const safeRows = Math.max(1, rows);
  return (
    <Card className="mt-7 overflow-hidden p-0">
      {/* Header row */}
      <div
        className="grid border-b border-app bg-surface-2/60"
        style={{ gridTemplateColumns: `minmax(11rem,1fr) repeat(${safeCols}, minmax(11rem,1fr))` }}
      >
        <div className="px-4 py-4">
          <div className="h-4 w-24 animate-pulse rounded bg-slate-500/15" />
        </div>
        {Array.from({ length: safeCols }).map((_, i) => (
          <div key={i} className="border-l border-app px-4 py-4">
            <div className="h-4 w-20 animate-pulse rounded bg-slate-500/15" />
          </div>
        ))}
      </div>
      {/* Body rows */}
      {Array.from({ length: safeRows }).map((_, ri) => (
        <div
          key={ri}
          className="grid border-b border-hairline last:border-b-0"
          style={{ gridTemplateColumns: `minmax(11rem,1fr) repeat(${safeCols}, minmax(11rem,1fr))` }}
        >
          <div className="px-4 py-4">
            <div className="h-3.5 w-28 animate-pulse rounded bg-slate-500/12" />
          </div>
          {Array.from({ length: safeCols }).map((_, i) => (
            <div key={i} className="space-y-2 border-l border-hairline px-4 py-4">
              <div className="h-6 w-16 animate-pulse rounded bg-slate-500/15" />
              <div className="h-3.5 w-14 animate-pulse rounded-full bg-slate-500/10" />
            </div>
          ))}
        </div>
      ))}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function ComparePage() {
  const [selected, setSelected] = useState<string[]>(DEFAULT_ISOS);
  const [data, setData] = useState<CompareCountry[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ---- Country directory (searchable picker source) --------------------------
  // Loaded once on mount. The picker searches this; compare draws on structured
  // facts, so we offer only jurisdictions with rate coverage (has_rates).
  const [countries, setCountries] = useState<CountryInfo[]>([]);

  useEffect(() => {
    let alive = true;
    getCountries()
      .then((cs) => {
        if (alive) setCountries(cs);
      })
      .catch(() => {
        /* picker falls back to the static JURISDICTIONS names + ISO order */
      });
    return () => {
      alive = false;
    };
  }, []);

  // Jurisdictions offered in the searchable add-picker (rate coverage only).
  const rateCountries = useMemo(
    () => countries.filter((c) => c.has_rates),
    [countries],
  );

  // Resolve an ISO-2 to a display name — prefer the live directory, fall back to
  // the static JURISDICTIONS list, then the raw ISO code.
  const nameFor = useCallback(
    (iso: string): string => {
      const up = iso.toUpperCase();
      const c = countries.find((x) => x.iso2.toUpperCase() === up);
      if (c) return c.name;
      const j = JURISDICTIONS.find((x) => x.iso === up);
      return j ? j.name : iso;
    },
    [countries],
  );

  // Canonical column/selection order. Prefer the directory's name-sorted order;
  // fall back to the static JURISDICTIONS order until it loads.
  const isoOrder = useMemo(
    () =>
      countries.length
        ? countries.map((c) => c.iso2)
        : JURISDICTIONS.map((j) => j.iso),
    [countries],
  );

  // The ISO set the *displayed* data belongs to — keeps columns aligned to the
  // response (not the in-flight selection) so the table never mismatches.
  const [loadedIsos, setLoadedIsos] = useState<string[]>(DEFAULT_ISOS);

  // ---- Measures (rows) the user chose to compare. /api/compare returns all of
  //      them per country; the user picks which to show, remembered locally.
  const [visibleKeys, setVisibleKeys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(MEASURES_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const valid = parsed.filter(
            (k): k is string =>
              typeof k === "string" && MEASURE_CATALOG.some((m) => m.key === k),
          );
          if (valid.length) return valid;
        }
      }
    } catch {
      /* ignore malformed storage */
    }
    return DEFAULT_MEASURE_KEYS;
  });

  // Persist the measure choice so it sticks between visits.
  useEffect(() => {
    try {
      localStorage.setItem(MEASURES_LS_KEY, JSON.stringify(visibleKeys));
    } catch {
      /* storage may be unavailable — selection still works in-session */
    }
  }, [visibleKeys]);

  // Add a measure (canonical order preserved); remove keeps at least one row.
  const addMeasure = useCallback((key: string) => {
    setVisibleKeys((prev) =>
      prev.includes(key)
        ? prev
        : MEASURE_CATALOG.map((m) => m.key).filter((k) => prev.includes(k) || k === key),
    );
  }, []);

  const removeMeasure = useCallback((key: string) => {
    setVisibleKeys((prev) => (prev.length <= 1 ? prev : prev.filter((k) => k !== key)));
  }, []);

  // Rows to render (in catalog order) + the measures still available to add.
  const factRows = useMemo(
    () => MEASURE_CATALOG.filter((m) => visibleKeys.includes(m.key)),
    [visibleKeys],
  );
  const addableMeasures = useMemo(
    () => MEASURE_CATALOG.filter((m) => !visibleKeys.includes(m.key)),
    [visibleKeys],
  );

  // Guard against out-of-order responses when the selection changes fast.
  const reqRef = useRef(0);

  const runCompare = useCallback(async (isos: string[]) => {
    if (isos.length < MIN_PICKS) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    const token = ++reqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await compare(isos);
      if (token !== reqRef.current) return; // superseded
      setData(res.countries);
      setLoadedIsos(isos);
    } catch (err: unknown) {
      if (token !== reqRef.current) return;
      setError(err instanceof Error ? err.message : String(err));
      setData(null);
    } finally {
      if (token === reqRef.current) setLoading(false);
    }
  }, []);

  // Fetch on mount and whenever the selection changes.
  useEffect(() => {
    void runCompare(selected);
  }, [selected, runCompare]);

  const addCountry = useCallback(
    (iso: string) => {
      setSelected((prev) => {
        if (prev.includes(iso)) return prev; // already picked
        if (prev.length >= MAX_PICKS) return prev; // hold the ceiling
        // Preserve canonical jurisdiction order for stable columns.
        const next = [...prev, iso];
        return isoOrder.filter((x) => next.includes(x));
      });
    },
    [isoOrder],
  );

  const removeCountry = useCallback((iso: string) => {
    setSelected((prev) =>
      prev.length <= MIN_PICKS ? prev : prev.filter((x) => x !== iso),
    );
  }, []);

  // Order the displayed columns to the loaded selection (already in canonical
  // order), falling back to whatever extra countries the server returned.
  const columns = useMemo<CompareCountry[]>(() => {
    if (!data) return [];
    const byIso = new Map(data.map((c) => [c.iso, c]));
    const ordered = loadedIsos
      .map((iso) => byIso.get(iso))
      .filter((c): c is CompareCountry => Boolean(c));
    // Include any extra countries the server returned but we didn't track.
    const seen = new Set(ordered.map((c) => c.iso));
    return [...ordered, ...data.filter((c) => !seen.has(c.iso))];
  }, [data, loadedIsos]);

  // Resolve the best row title: first non-empty label across columns, else the
  // canonical fallback label (the brief asks for facts[].label as the title).
  const rowTitle = useCallback(
    (key: string): string => {
      for (const c of columns) {
        const f = c.facts[key];
        if (f?.label) return f.label;
      }
      return FALLBACK_LABELS[key] ?? key;
    },
    [columns],
  );

  // Per-jurisdiction verified tally for the column subhead (over chosen rows).
  const verifiedCount = useCallback(
    (c: CompareCountry): number => {
      return factRows.reduce((n, r) => {
        const f = c.facts[r.key];
        return n + (f && f.value && f.verified ? 1 : 0);
      }, 0);
    },
    [factRows],
  );

  const gridCols = `minmax(11rem,1.1fr) repeat(${Math.max(1, columns.length)}, minmax(11rem,1fr))`;

  // ---- Register what's on screen with the page assistant (contract §8) -------
  // Describe the selected countries and the measures being compared so the
  // Copilot dock / inline-explain answers are grounded in the current view.
  // Everything below is guarded against the not-yet-loaded / empty states.
  const countryNames = columns.length
    ? columns.map((c) => `${c.country} (${c.iso})`)
    : selected.map((iso) => `${nameFor(iso)} (${iso})`);
  const measureLabels = factRows.map((m) => m.label);
  const assistantSummary = error
    ? `Compare view: couldn't load the comparison for ${countryNames.join(", ") || "the selected jurisdictions"}.`
    : selected.length < MIN_PICKS
      ? `Compare view: pick at least ${MIN_PICKS} jurisdictions to build a side-by-side comparison.`
      : `Comparing ${countryNames.length} jurisdictions — ${countryNames.join(", ")} — across ${measureLabels.length} tax measures: ${measureLabels.join(", ")}. Each figure shows its corroboration state (2+ independent sources = corroborated, 1 = flagged).`;

  usePageAssistant({
    page: "compare",
    title: "Compare Jurisdictions",
    summary: assistantSummary,
    data: {
      selected,
      loaded: loadedIsos,
      countries: countryNames,
      measures: factRows.map((m) => ({ key: m.key, label: m.label })),
      loading,
      error: error ?? undefined,
    },
  });

  return (
    <section className="py-10">
      {/* ---- Header ----------------------------------------------------- */}
      <header className="animate-rise">
        <div className="flex items-center gap-2.5">
          <Columns
            size={22}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
            Side by side
          </span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          Compare Jurisdictions
        </h1>
        <p className="prose-tax mt-4 max-w-2xl text-[15px] leading-relaxed text-muted">
          Line up the headline tax rates across {MIN_PICKS}–{MAX_PICKS} jurisdictions. Every figure
          carries its{" "}
          <InlineExplain term="Corroboration">corroboration state</InlineExplain> and the{" "}
          <InlineExplain term="Source family">source families</InlineExplain> behind it —{" "}
          <InlineExplain term="Corroborated">corroborated</InlineExplain> when 2+
          independent secondary sources agree,{" "}
          <InlineExplain term="Flagged (single-source)">flagged</InlineExplain> when only one reports it.
        </p>

        {/* How to read this — orients the rows/columns/badges at a glance. */}
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-xl border border-app bg-surface-2/50 px-4 py-3 text-[13px] text-muted">
          <span className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-faint">
            How to read this
          </span>
          <span>
            <span className="font-semibold text-app">Each row</span> is a tax measure
          </span>
          <span aria-hidden="true" className="text-faint">·</span>
          <span>
            <span className="font-semibold text-app">each column</span> a country
          </span>
          <span aria-hidden="true" className="text-faint">·</span>
          <span>
            the badge under each figure shows{" "}
            <span className="font-semibold text-verified">how many sources</span> back it
            (2+ means <InlineExplain term="Corroborated">corroborated</InlineExplain>)
          </span>
        </div>
      </header>

      {/* ---- Picker ----------------------------------------------------- */}
      <div className="mt-7 animate-rise" style={{ animationDelay: "40ms" }}>
        <div className="mb-2 flex items-center justify-between gap-3">
          <span className="text-[11px] font-bold uppercase tracking-[0.14em] text-faint">
            Jurisdictions
          </span>
          <span className="font-mono text-[11px] font-semibold tracking-wide text-muted tnum">
            {selected.length}/{MAX_PICKS} selected
          </span>
        </div>
        <JurisdictionPicker
          selected={selected}
          countries={rateCountries}
          nameFor={nameFor}
          onAdd={addCountry}
          onRemove={removeCountry}
          disabled={loading}
        />
      </div>

      {/* ---- Measures toolbar — add/remove the rows being compared ------- */}
      <div
        className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-app bg-surface-2/40 px-4 py-3 animate-rise"
        style={{ animationDelay: "60ms" }}
      >
        <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-faint">
          <Columns size={13} strokeWidth={2.5} aria-hidden="true" />
          Measures
          <span className="font-mono tnum text-muted">· {factRows.length}</span>
        </span>

        {addableMeasures.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] text-muted">Want to compare another?</span>
            {addableMeasures.map((m) => (
              <button
                key={m.key}
                type="button"
                onClick={() => addMeasure(m.key)}
                title={`Add row: ${m.label}`}
                aria-label={`Add ${m.label} to the comparison`}
                className={[
                  "inline-flex cursor-pointer items-center gap-1 rounded-lg border border-dashed border-primary/40 bg-primary/5 px-2.5 py-1",
                  "font-mono text-[11px] font-semibold text-primary-2 transition-all duration-200",
                  "hover:-translate-y-0.5 hover:border-primary hover:bg-primary/10",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                ].join(" ")}
              >
                <Plus size={12} strokeWidth={2.75} aria-hidden="true" />
                {m.short}
              </button>
            ))}
          </div>
        ) : (
          <span className="text-[12px] text-muted">
            All measures shown — hover a row and click{" "}
            <span className="font-semibold text-app">×</span> to remove one.
          </span>
        )}
      </div>

      {/* ---- Body ------------------------------------------------------- */}
      {error ? (
        <Card className="mt-7 flex flex-col items-start gap-3 border-danger/40 p-5 sm:flex-row">
          <AlertCircle
            size={20}
            strokeWidth={2.25}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-danger"
          />
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-lg font-semibold text-app">
              Couldn&apos;t load the comparison
            </h3>
            <p className="mt-1 break-words text-sm text-muted">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => void runCompare(selected)}
            disabled={loading}
            className={[
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold",
              "border border-app bg-surface text-app",
              "transition-colors duration-200 hover:border-primary/60 hover:bg-primary/10",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              "disabled:cursor-wait disabled:opacity-70",
            ].join(" ")}
          >
            <RotateCcw
              size={14}
              strokeWidth={2.5}
              aria-hidden="true"
              className={loading ? "animate-spin" : ""}
            />
            Retry
          </button>
        </Card>
      ) : loading && !data ? (
        <TableSkeleton cols={selected.length} rows={factRows.length} />
      ) : selected.length < MIN_PICKS ? (
        <Card className="mt-7 flex flex-col items-center gap-3 p-10 text-center">
          <Columns size={28} strokeWidth={1.75} aria-hidden="true" className="text-faint" />
          <div>
            <p className="font-display text-lg font-semibold text-app">Pick at least two</p>
            <p className="mt-1 text-sm text-muted">
              Select {MIN_PICKS}–{MAX_PICKS} jurisdictions above to build the comparison.
            </p>
          </div>
        </Card>
      ) : columns.length === 0 ? (
        <Card className="mt-7 flex flex-col items-center gap-3 p-10 text-center">
          <AlertTriangle size={28} strokeWidth={1.75} aria-hidden="true" className="text-faint" />
          <div>
            <p className="font-display text-lg font-semibold text-app">Nothing to compare</p>
            <p className="mt-1 text-sm text-muted">
              No data came back for the selected jurisdictions. Try a different mix.
            </p>
          </div>
        </Card>
      ) : (
        <Card
          className="relative mt-7 animate-rise overflow-x-auto p-0"
          style={{ animationDelay: "80ms" }}
        >
          {/* Subtle refresh veil when re-running with data already on screen */}
          {loading && (
            <div
              className="pointer-events-none absolute right-4 top-4 z-10 inline-flex items-center gap-1.5 rounded-full border border-app bg-surface/90 px-2.5 py-1 font-mono text-[11px] font-semibold text-muted shadow-sm backdrop-blur"
              aria-live="polite"
            >
              <Loader2 size={12} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
              Updating
            </div>
          )}

          <div className="min-w-[44rem]">
            {/* ---- Column header rail ---- */}
            <div
              className="grid border-b border-app bg-surface-2/70"
              style={{ gridTemplateColumns: gridCols }}
            >
              <div className="flex items-center px-4 py-4">
                <span className="text-[11px] font-bold uppercase tracking-[0.16em] text-faint">
                  Tax measure
                </span>
              </div>
              {columns.map((c) => {
                const vc = verifiedCount(c);
                return (
                  <div
                    key={c.iso}
                    className="border-l border-app px-4 py-4"
                  >
                    <div className="flex items-center gap-2">
                      <span className="rounded-md bg-primary/15 px-1.5 py-0.5 font-mono text-[11px] font-bold tracking-wide text-primary-2">
                        {c.iso}
                      </span>
                      {!c.found && (
                        <span
                          className="font-mono text-[10px] uppercase tracking-wide text-faint"
                          title="Limited coverage for this jurisdiction"
                        >
                          sparse
                        </span>
                      )}
                    </div>
                    <div className="mt-1.5 font-display text-base font-semibold leading-tight text-app">
                      {c.country}
                    </div>
                    <div className="mt-1 inline-flex items-center gap-1 font-mono text-[11px] tracking-wide text-faint tnum">
                      <ShieldCheck
                        size={11}
                        strokeWidth={2.5}
                        aria-hidden="true"
                        className={vc > 0 ? "text-verified" : "text-faint"}
                      />
                      {vc}/{factRows.length} corroborated
                    </div>
                  </div>
                );
              })}
            </div>

            {/* ---- Fact rows ---- */}
            {factRows.map((row, rowIdx) => (
              <div
                key={row.key}
                className={[
                  "group grid border-b border-hairline last:border-b-0",
                  "transition-colors duration-150",
                  "hover:bg-primary/[0.04] dark:hover:bg-primary/[0.07]",
                ].join(" ")}
                style={{ gridTemplateColumns: gridCols }}
              >
                {/* Row header — the tax measure (+ remove control on hover) */}
                <div
                  className={[
                    "flex flex-col justify-center gap-1 px-4 py-3.5",
                    rowIdx % 2 === 1 ? "bg-surface-2/30" : "",
                  ].join(" ")}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="font-display text-[14px] font-semibold leading-snug text-app">
                      <InlineExplain term={rowTitle(row.key)}>{rowTitle(row.key)}</InlineExplain>
                    </span>
                    {factRows.length > 1 && (
                      <button
                        type="button"
                        onClick={() => removeMeasure(row.key)}
                        title={`Remove ${row.short}`}
                        aria-label={`Remove ${rowTitle(row.key)} from the comparison`}
                        className={[
                          "inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-faint",
                          "opacity-0 transition-all duration-150 group-hover:opacity-100",
                          "hover:bg-danger/10 hover:text-danger focus-visible:opacity-100",
                          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/50",
                        ].join(" ")}
                      >
                        <X size={13} strokeWidth={2.75} aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  <span className="mt-1 inline-flex w-fit items-center rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-primary-2">
                    {row.short}
                  </span>
                </div>

                {/* One cell per country */}
                {columns.map((c) => (
                  <div
                    key={c.iso}
                    className={[
                      "border-l border-hairline",
                      rowIdx % 2 === 1 ? "bg-surface-2/30 group-hover:bg-transparent" : "",
                    ].join(" ")}
                  >
                    <FactCell fact={c.facts[row.key]} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* ---- Legend ----------------------------------------------------- */}
      {columns.length > 0 && !error && (
        <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2 text-[11px] text-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-verified/15 px-1.5 py-0.5 font-semibold tracking-wide text-verified ring-1 ring-verified/40">
              <ShieldCheck size={10} strokeWidth={2.75} aria-hidden="true" />
              2+ sources
            </span>
            corroborated — independent sources agree
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center gap-1 rounded-full bg-warn/15 px-1.5 py-0.5 font-semibold tracking-wide text-warn ring-1 ring-warn/40">
              <AlertTriangle size={10} strokeWidth={2.75} aria-hidden="true" />
              1 source
            </span>
            reported by one source only
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="font-mono text-base font-semibold text-faint">—</span>
            not in your sources
          </span>
        </div>
      )}
    </section>
  );
}
