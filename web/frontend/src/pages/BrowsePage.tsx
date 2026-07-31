import { useEffect, useMemo, useRef, useState } from "react";
import {
  Globe2,
  Table2,
  TrendingUp,
  AlertCircle,
  Loader2,
  Inbox,
  ExternalLink,
  ArrowUpRight,
  ScrollText,
  FileText,
  Scale,
  ChevronDown,
  Bell,
  BellRing,
} from "lucide-react";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import SourceChip from "../components/SourceChip";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  getCountries,
  getRates,
  getStats,
  getForms,
  getFollows,
  followCountry,
  unfollowCountry,
} from "../lib/api";
import type { CountryInfo, Rate, Stat, FormRule } from "../lib/api";

// -----------------------------------------------------------------------------
// Countries come from GET /api/countries (the full directory + coverage flags).
// ISO2 drives /rates + /forms; ISO3 drives /stats. The rates view is limited to
// jurisdictions with `has_rates`; the revenue chart to those with `has_revenue`.
// -----------------------------------------------------------------------------

const STATS_INDICATOR = "Tax revenue";

/** Preferred default jurisdiction (ISO-2) when it's available in the directory. */
const DEFAULT_ISO2 = "IE";

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** The API returns rate_pct / tax_year as strings; coerce defensively. */
function toNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v));
  return Number.isFinite(n) ? n : null;
}

/** Friendly labels for the terse tax_type codes the dataset uses. */
const TAX_TYPE_LABELS: Record<string, string> = {
  CIT: "Corporate income tax",
  PIT_top: "Personal income tax (top)",
  VAT_GST: "VAT / GST",
  WHT_dividends: "Withholding — dividends",
  WHT_interest: "Withholding — interest",
  WHT_royalties: "Withholding — royalties",
};

function taxTypeLabel(code: string): string {
  return TAX_TYPE_LABELS[code] ?? code;
}

/** Format a percentage, dropping a trailing ".0". */
function pct(n: number | null): string {
  if (n === null) return "—";
  return `${Number.isInteger(n) ? n : n.toFixed(2).replace(/\.?0+$/, "")}%`;
}

/** Normalize the dataset's raw unit strings ("pct_gdp", "percent of GDP") to one
 *  human label so IMF and OECD series don't read as different things. */
function prettyUnit(unit: string): string {
  const u = (unit || "").toLowerCase().replace(/[_\s]+/g, " ").trim();
  if (u === "pct gdp" || u === "percent of gdp" || u === "% of gdp") return "% of GDP";
  return unit;
}

/** Only treat http(s) URLs as safe to link out to (guards against javascript:,
 *  data:, and other schemes that might appear in curated `official_url` data). */
function isHttpUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

// -----------------------------------------------------------------------------
// Inline SVG trend chart (no chart library) — bold gradient-filled area + bars +
// a glowing sparkline. Figures stay legible; the chart reads as a centerpiece.
// -----------------------------------------------------------------------------

interface SeriesPoint {
  year: number;
  value: number;
}

interface RevenueChartProps {
  points: SeriesPoint[];
  /** Bar / line color (family identity). */
  color: string;
  unit: string;
  /** Stable id so multiple charts on a page don't share <defs>. */
  gradId: string;
}

function RevenueChart({ points, color, unit, gradId }: RevenueChartProps) {
  // Geometry — a fixed viewBox we scale into; responsive via width=100%.
  const W = 760;
  const H = 260;
  const PAD = { top: 22, right: 18, bottom: 32, left: 44 };
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;

  const [hover, setHover] = useState<number | null>(null);

  const sorted = useMemo(
    () => [...points].sort((a, b) => a.year - b.year),
    [points],
  );

  const { yMin, yMax } = useMemo(() => {
    const vals = sorted.map((p) => p.value);
    const lo = Math.min(...vals);
    const hi = Math.max(...vals);
    // Pad the band a little so bars/line don't kiss the edges.
    const span = hi - lo || 1;
    return { yMin: Math.max(0, lo - span * 0.12), yMax: hi + span * 0.12 };
  }, [sorted]);

  const x = (i: number) =>
    PAD.left + (sorted.length === 1 ? innerW / 2 : (i / (sorted.length - 1)) * innerW);
  const y = (v: number) =>
    PAD.top + innerH - ((v - yMin) / (yMax - yMin || 1)) * innerH;

  const barW = Math.max(2, Math.min(20, (innerW / sorted.length) * 0.5));

  // Gridlines / y-axis ticks (4 bands).
  const ticks = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i <= 4; i++) out.push(yMin + ((yMax - yMin) * i) / 4);
    return out;
  }, [yMin, yMax]);

  const linePath = sorted
    .map((p, i) => `${i === 0 ? "M" : "L"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`)
    .join(" ");

  // Closed path for the gradient area fill (line → baseline → back).
  const baseline = PAD.top + innerH;
  const areaPath =
    sorted.length > 0
      ? `${linePath} L${x(sorted.length - 1).toFixed(1)},${baseline} L${x(0).toFixed(1)},${baseline} Z`
      : "";

  // Sparse x labels so they never collide (first, last, and a few between).
  const labelEvery = Math.max(1, Math.ceil(sorted.length / 8));

  return (
    <div className="w-full">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        width="100%"
        role="img"
        aria-label={`Tax revenue (${unit}) by year`}
        className="select-none overflow-visible"
        onMouseLeave={() => setHover(null)}
      >
        <defs>
          {/* Soft vertical gradient under the line — bold but not heavy. */}
          <linearGradient id={`${gradId}-area`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.34} />
            <stop offset="100%" stopColor={color} stopOpacity={0.02} />
          </linearGradient>
          {/* Glow filter for the sparkline + active node. */}
          <filter id={`${gradId}-glow`} x="-30%" y="-30%" width="160%" height="160%">
            <feGaussianBlur stdDeviation="3.2" result="blur" />
            <feMerge>
              <feMergeNode in="blur" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {/* Gridlines + y ticks */}
        {ticks.map((t, i) => {
          const gy = y(t);
          return (
            <g key={i}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={gy}
                y2={gy}
                stroke="var(--hairline)"
                strokeWidth={1}
                strokeDasharray={i === 0 ? "0" : "2 5"}
                opacity={i === 0 ? 0.9 : 0.7}
              />
              <text
                x={PAD.left - 10}
                y={gy + 3.5}
                textAnchor="end"
                fontSize={10.5}
                fontWeight={600}
                fill="var(--muted)"
                fontFamily="'JetBrains Mono', ui-monospace, monospace"
              >
                {t.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Gradient area fill */}
        {areaPath && <path d={areaPath} fill={`url(#${gradId}-area)`} stroke="none" />}

        {/* Bars — sharp, accent-keyed; the active one lights up. */}
        {sorted.map((p, i) => {
          const bx = x(i) - barW / 2;
          const by = y(p.value);
          const active = hover === i;
          return (
            <rect
              key={p.year}
              x={bx}
              y={by}
              width={barW}
              height={baseline - by}
              rx={2}
              fill={color}
              opacity={active ? 0.95 : 0.22}
              className="transition-opacity duration-200"
            />
          );
        })}

        {/* Connecting sparkline — glowing */}
        <path
          d={linePath}
          fill="none"
          stroke={color}
          strokeWidth={2.6}
          strokeLinejoin="round"
          strokeLinecap="round"
          filter={`url(#${gradId}-glow)`}
        />

        {/* Points + invisible hit targets */}
        {sorted.map((p, i) => {
          const active = hover === i;
          return (
            <g key={`pt-${p.year}`}>
              <circle
                cx={x(i)}
                cy={y(p.value)}
                r={active ? 5 : 2.5}
                fill="var(--surface)"
                stroke={color}
                strokeWidth={active ? 2.5 : 2}
                filter={active ? `url(#${gradId}-glow)` : undefined}
                className="transition-all duration-200"
              />
              <rect
                x={x(i) - innerW / sorted.length / 2}
                y={PAD.top}
                width={innerW / sorted.length}
                height={innerH}
                fill="transparent"
                onMouseEnter={() => setHover(i)}
              >
                <title>{`${p.year}: ${p.value.toFixed(2)} (${unit})`}</title>
              </rect>
            </g>
          );
        })}

        {/* X axis labels */}
        {sorted.map((p, i) =>
          i % labelEvery === 0 || i === sorted.length - 1 ? (
            <text
              key={`xl-${p.year}`}
              x={x(i)}
              y={H - 10}
              textAnchor="middle"
              fontSize={10.5}
              fontWeight={600}
              fill="var(--muted)"
              fontFamily="'JetBrains Mono', ui-monospace, monospace"
            >
              {p.year}
            </text>
          ) : null,
        )}

        {/* Hover marker line + mono readout */}
        {hover !== null && sorted[hover] && (
          <g>
            <line
              x1={x(hover)}
              x2={x(hover)}
              y1={PAD.top}
              y2={baseline}
              stroke={color}
              strokeWidth={1.25}
              strokeDasharray="2 3"
              opacity={0.7}
            />
            <text
              x={Math.min(W - PAD.right, Math.max(PAD.left, x(hover)))}
              y={PAD.top - 7}
              textAnchor="middle"
              fontSize={12}
              fontWeight={700}
              fill="var(--text)"
              fontFamily="'JetBrains Mono', ui-monospace, monospace"
            >
              {sorted[hover].year} · {sorted[hover].value.toFixed(2)}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Small UI atoms
// -----------------------------------------------------------------------------

function StateNote({
  icon,
  title,
  detail,
  tone = "muted",
}: {
  icon: React.ReactNode;
  title: string;
  detail?: string;
  tone?: "muted" | "danger";
}) {
  return (
    <div
      className={[
        "flex items-center gap-3 rounded-lg border border-dashed border-app bg-app/30 px-4 py-7",
        tone === "danger" ? "text-danger" : "text-muted",
      ].join(" ")}
    >
      <span aria-hidden="true" className="shrink-0">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-sm font-semibold text-app">{title}</p>
        {detail && <p className="mt-0.5 text-xs leading-relaxed">{detail}</p>}
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Forms & rules — one expandable reference row.
// Rendered as REFERENCE (authority chip + official link), never with a green
// "Verified" badge: these aren't part of the 2+-family corroboration model.
// -----------------------------------------------------------------------------

function FormRuleRow({ item }: { item: FormRule }) {
  const [open, setOpen] = useState(false);

  const isForm = item.kind === "form";
  // Second-line detail fields, only the non-empty ones.
  const detailFields: { label: string; value: string }[] = [];
  if (item.applies_to?.trim())
    detailFields.push({ label: "Applies to", value: item.applies_to });
  if (isForm && item.deadline?.trim())
    detailFields.push({ label: "Deadline", value: item.deadline });
  if (!isForm && item.thresholds?.trim())
    detailFields.push({ label: "Thresholds", value: item.thresholds });
  if (item.notes?.trim()) detailFields.push({ label: "Notes", value: item.notes });

  const hasDetail = detailFields.length > 0;
  const linkable = isHttpUrl(item.official_url);

  return (
    <div
      className={[
        "group border-b border-hairline last:border-0",
        "transition-colors duration-200",
        "hover:bg-primary/[0.05]",
      ].join(" ")}
    >
      <div className="flex items-start gap-3 px-5 py-3">
        {/* Code badge — prominent mono token */}
        <span className="mt-0.5 shrink-0 rounded-md border border-app bg-surface-2 px-2 py-1 font-mono text-[13px] font-bold tracking-tight text-primary tnum dark:text-primary-2">
          {item.code}
        </span>

        <div className="min-w-0 flex-1">
          {/* Name + chips */}
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="font-semibold text-app">{item.name}</span>
            {item.category?.trim() && (
              <span className="rounded-full border border-app bg-app/40 px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-muted">
                {item.category}
              </span>
            )}
            {/* Authority chip — the "Reference" treatment (no Verified badge). */}
            {item.authority?.trim() && <SourceChip family={item.authority} />}
          </div>

          {/* Purpose */}
          {item.purpose?.trim() && (
            <p className="text-readable measure mt-1 text-[13px] text-muted">{item.purpose}</p>
          )}

          {/* Expandable detail */}
          {hasDetail && open && (
            <dl className="mt-2.5 grid gap-x-6 gap-y-1.5 border-t border-hairline pt-2.5 sm:grid-cols-[auto_1fr]">
              {detailFields.map((f) => (
                <div key={f.label} className="contents">
                  <dt className="text-[10px] font-semibold uppercase tracking-[0.1em] text-faint sm:pt-0.5">
                    {f.label}
                  </dt>
                  <dd className="text-[13px] leading-relaxed text-muted">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>

        {/* Actions: expand toggle + official link */}
        <div className="flex shrink-0 items-center gap-1.5">
          {hasDetail && (
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              aria-label={open ? "Hide details" : "Show details"}
              className={[
                "inline-flex cursor-pointer items-center gap-1 rounded-md border border-app bg-surface px-2 py-1",
                "text-[11px] font-semibold text-muted",
                "transition-all duration-200 hover:border-primary-2/50 hover:text-app",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              ].join(" ")}
            >
              <ChevronDown
                size={13}
                strokeWidth={2.5}
                aria-hidden="true"
                className={["transition-transform duration-200", open ? "rotate-180" : ""].join(" ")}
              />
              {open ? "Less" : "More"}
            </button>
          )}
          {linkable && (
            <a
              href={item.official_url}
              target="_blank"
              rel="noopener noreferrer"
              className={[
                "inline-flex items-center gap-1 rounded-md border border-app bg-surface px-2 py-1",
                "font-mono text-[11px] font-semibold text-primary dark:text-primary-2",
                "transition-all duration-200 hover:border-primary-2/60 hover:bg-primary/5",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              ].join(" ")}
              title={`Official source — ${item.authority || item.jurisdiction}`}
            >
              Official
              <ExternalLink size={11} strokeWidth={2.5} aria-hidden="true" />
            </a>
          )}
        </div>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

type FormsFilter = "all" | "form" | "concept";

export default function BrowsePage() {
  // The full jurisdiction directory (coverage flags included). Fetched on mount.
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [countriesError, setCountriesError] = useState<string | null>(null);

  // Two independent selections (both ISO-2): the rates table + forms follow one
  // jurisdiction (must have rates on file); the revenue chart follows another
  // (must have revenue on file). They start on the same default when possible.
  const [ratesIso2, setRatesIso2] = useState("");
  const [revenueIso2, setRevenueIso2] = useState("");

  const [rates, setRates] = useState<Rate[] | null>(null);
  const [ratesLoading, setRatesLoading] = useState(true);
  const [ratesError, setRatesError] = useState<string | null>(null);

  const [stats, setStats] = useState<Stat[] | null>(null);
  const [statsLoading, setStatsLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Curated forms & rules for the selected jurisdiction (reference data).
  const [forms, setForms] = useState<FormRule[] | null>(null);
  const [formsLoading, setFormsLoading] = useState(true);
  const [formsError, setFormsError] = useState<string | null>(null);
  const [formsFilter, setFormsFilter] = useState<FormsFilter>("all");

  // Which revenue series (by source family) is on the chart.
  const [activeSeries, setActiveSeries] = useState<string | null>(null);

  // Followed countries (drives the Follow toggle on the rates jurisdiction).
  // null until loaded; if the fetch fails the toggle simply doesn't render.
  const [followed, setFollowed] = useState<Set<string> | null>(null);
  const [followBusy, setFollowBusy] = useState(false);

  // Guard against out-of-order responses when the user clicks quickly. Rates and
  // revenue follow independent selections, so each gets its own request token.
  const ratesReqRef = useRef(0);
  const statsReqRef = useRef(0);
  // Separate token for the forms fetch so it stays independent of rates/stats.
  const formsReqRef = useRef(0);

  // Fetch the full jurisdiction directory once, then seed both selections.
  useEffect(() => {
    let live = true;
    setCountriesLoading(true);
    setCountriesError(null);

    getCountries()
      .then((data) => {
        if (!live) return;
        setCountries(data);
        const rateable = data.filter((c) => c.has_rates);
        const revenueable = data.filter((c) => c.has_revenue);
        const pick = (pool: CountryInfo[]) =>
          pool.find((c) => c.iso2 === DEFAULT_ISO2)?.iso2 ?? pool[0]?.iso2 ?? "";
        setRatesIso2((cur) => cur || pick(rateable));
        setRevenueIso2((cur) => cur || pick(revenueable));
      })
      .catch((err: unknown) => {
        if (!live) return;
        setCountriesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (live) setCountriesLoading(false);
      });

    return () => {
      live = false;
    };
  }, []);

  // Load the user's follows once so the toggle reflects real state.
  useEffect(() => {
    let live = true;
    getFollows()
      .then((rows) => {
        if (live) setFollowed(new Set(rows.map((r) => r.iso)));
      })
      .catch(() => {
        /* keep null — the toggle stays hidden */
      });
    return () => {
      live = false;
    };
  }, []);

  const isFollowingRates = followed?.has(ratesIso2) ?? false;

  // Follow/unfollow the rates jurisdiction. State only changes after the API
  // confirms, so the button never lies about what's stored.
  async function toggleFollow() {
    if (!ratesIso2 || !followed || followBusy) return;
    setFollowBusy(true);
    try {
      if (followed.has(ratesIso2)) {
        await unfollowCountry(ratesIso2);
        setFollowed((s) => {
          const next = new Set(s ?? []);
          next.delete(ratesIso2);
          return next;
        });
      } else {
        const res = await followCountry(ratesIso2);
        setFollowed((s) => new Set(s ?? []).add(res.iso));
      }
    } catch {
      /* leave the toggle as-is — nothing was stored */
    } finally {
      setFollowBusy(false);
    }
  }

  // The country records behind each selection (name/iso3 come from the directory).
  const ratesCountry = useMemo(
    () => countries.find((c) => c.iso2 === ratesIso2) ?? null,
    [countries, ratesIso2],
  );
  const revenueCountry = useMemo(
    () => countries.find((c) => c.iso2 === revenueIso2) ?? null,
    [countries, revenueIso2],
  );

  // Rates table follows the rates selection (ISO-2). Forms follow it too (below).
  useEffect(() => {
    if (!ratesIso2) return;
    const token = ++ratesReqRef.current;
    setRatesLoading(true);
    setRatesError(null);

    getRates(ratesIso2)
      .then((data) => {
        if (token !== ratesReqRef.current) return;
        setRates(data);
      })
      .catch((err: unknown) => {
        if (token !== ratesReqRef.current) return;
        setRates(null);
        setRatesError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (token === ratesReqRef.current) setRatesLoading(false);
      });
  }, [ratesIso2]);

  // Revenue chart follows the revenue selection (ISO-3 via the directory record).
  useEffect(() => {
    if (!revenueCountry) return;
    const token = ++statsReqRef.current;
    setStatsLoading(true);
    setStatsError(null);

    getStats({ indicator: STATS_INDICATOR, country: revenueCountry.iso3, limit: 200 })
      .then((data) => {
        if (token !== statsReqRef.current) return;
        setStats(data);
      })
      .catch((err: unknown) => {
        if (token !== statsReqRef.current) return;
        setStats(null);
        setStatsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (token === statsReqRef.current) setStatsLoading(false);
      });
  }, [revenueCountry]);

  // Forms & rules — fetched independently so a forms failure never breaks the
  // rates table or revenue chart. Own request token guards out-of-order replies.
  useEffect(() => {
    if (!ratesIso2) return;
    const token = ++formsReqRef.current;
    setFormsLoading(true);
    setFormsError(null);

    getForms(ratesIso2)
      .then((data) => {
        if (token !== formsReqRef.current) return;
        setForms(data.items);
      })
      .catch((err: unknown) => {
        if (token !== formsReqRef.current) return;
        setForms(null);
        setFormsError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (token === formsReqRef.current) setFormsLoading(false);
      });
  }, [ratesIso2]);

  // Group revenue stats into one series per source family.
  const series = useMemo(() => {
    const groups = new Map<
      string,
      { slug: string; indicator: string; unit: string; points: SeriesPoint[] }
    >();
    for (const s of stats ?? []) {
      const g = groups.get(s.source_slug) ?? {
        slug: s.source_slug,
        indicator: s.indicator,
        unit: s.unit,
        points: [],
      };
      const v = toNum(s.value);
      const yr = toNum(s.year);
      if (v !== null && yr !== null) g.points.push({ year: yr, value: v });
      groups.set(s.source_slug, g);
    }
    return [...groups.values()].filter((g) => g.points.length > 0);
  }, [stats]);

  // Keep the active series valid as data changes.
  useEffect(() => {
    if (series.length === 0) {
      setActiveSeries(null);
      return;
    }
    setActiveSeries((cur) =>
      cur && series.some((s) => s.slug === cur) ? cur : series[0].slug,
    );
  }, [series]);

  const chart = series.find((s) => s.slug === activeSeries) ?? series[0];

  // Map source_slug -> family name for the chip color.
  const slugFamily: Record<string, string> = {
    imf: "IMF",
    oecd: "OECD",
    worldbank: "World Bank",
    "world-bank": "World Bank",
  };
  const familyFor = (slug: string) =>
    slugFamily[slug] ?? slug.toUpperCase();

  // Bar/line colors keyed to family identity (CONTRACT chip palette).
  const seriesColor: Record<string, string> = {
    imf: "#1F6FB2",
    oecd: "#0F4C81",
    worldbank: "#002244",
    "world-bank": "#002244",
  };
  const colorFor = (slug: string) => seriesColor[slug] ?? "var(--primary)";

  const sortedPoints = chart
    ? [...chart.points].sort((a, b) => a.year - b.year)
    : [];
  const latest = sortedPoints.length ? sortedPoints[sortedPoints.length - 1] : null;
  const earliest = sortedPoints.length ? sortedPoints[0] : null;
  // Long-run change between the first and last observed year (mono delta KPI).
  const delta =
    latest && earliest && latest.year !== earliest.year
      ? latest.value - earliest.value
      : null;

  // Split curated forms & rules into the two groups, honoring the filter toggle.
  const filingForms = useMemo(
    () =>
      (forms ?? []).filter(
        (f) => f.kind === "form" && (formsFilter === "all" || formsFilter === "form"),
      ),
    [forms, formsFilter],
  );
  const rulesConcepts = useMemo(
    () =>
      (forms ?? []).filter(
        (f) => f.kind === "concept" && (formsFilter === "all" || formsFilter === "concept"),
      ),
    [forms, formsFilter],
  );
  const formsCount = forms?.length ?? 0;
  const visibleFormsCount = filingForms.length + rulesConcepts.length;

  // Display names, falling back to the ISO code before the directory resolves.
  const ratesName = ratesCountry?.name ?? ratesIso2 ?? "—";
  const revenueName = revenueCountry?.name ?? revenueIso2 ?? "—";

  // ---- Register what's on screen with the page assistant ------------------
  // A short, live summary of the current view + the key state object, so the
  // Copilot dock and inline-explain popovers can ground answers in exactly what
  // the user is looking at. All fields guard against not-yet-loaded state.
  const rateCount = rates?.length ?? 0;
  const taxTypesOnScreen = (rates ?? []).map((r) => r.tax_type);
  const assistantSummary = useMemo(() => {
    const bits: string[] = [`Statutory rates for ${ratesName} (${ratesIso2}).`];
    if (ratesLoading) bits.push("Statutory rates are loading.");
    else if (ratesError) bits.push("Statutory rates failed to load.");
    else if (rateCount === 0) bits.push(`No statutory-rate rows on file for ${ratesName}.`);
    else bits.push(`${rateCount} statutory-rate row${rateCount === 1 ? "" : "s"} (${taxTypesOnScreen.join(", ")}).`);

    bits.push(`Tax-revenue chart for ${revenueName} (${revenueIso2}).`);
    if (chart && latest) {
      bits.push(
        `Tax revenue is ${latest.value.toFixed(1)}% of GDP (${latest.year}) via ${familyFor(chart.slug)}` +
          (delta !== null ? `, ${delta > 0 ? "+" : ""}${delta.toFixed(1)}pp since ${earliest!.year}.` : "."),
      );
      if (series.length > 1) bits.push(`Two source series available (${series.map((s) => familyFor(s.slug)).join(" vs ")}).`);
    } else if (!statsLoading && !statsError) {
      bits.push("No tax-revenue series available for this jurisdiction.");
    }

    if (formsCount > 0) bits.push(`${formsCount} curated form${formsCount === 1 ? "" : "s"} & rule${formsCount === 1 ? "" : "s"}.`);
    return bits.join(" ");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ratesName,
    ratesIso2,
    revenueName,
    revenueIso2,
    ratesLoading,
    ratesError,
    rateCount,
    chart?.slug,
    latest?.value,
    latest?.year,
    delta,
    series.length,
    statsLoading,
    statsError,
    formsCount,
  ]);

  usePageAssistant({
    page: "browse",
    title: `Rates & revenue — ${ratesName}`,
    summary: assistantSummary,
    data: {
      rates_jurisdiction: ratesCountry
        ? { name: ratesCountry.name, iso2: ratesCountry.iso2, iso3: ratesCountry.iso3 }
        : { name: ratesName, iso2: ratesIso2, iso3: null },
      revenue_jurisdiction: revenueCountry
        ? { name: revenueCountry.name, iso2: revenueCountry.iso2, iso3: revenueCountry.iso3 }
        : { name: revenueName, iso2: revenueIso2, iso3: null },
      rates: (rates ?? []).map((r) => ({
        tax_type: r.tax_type,
        label: taxTypeLabel(r.tax_type),
        rate_pct: toNum(r.rate_pct),
        tax_year: toNum(r.tax_year),
        source: familyFor(r.source_slug),
      })),
      revenue: chart
        ? {
            source: familyFor(chart.slug),
            unit: prettyUnit(chart.unit),
            latest: latest ? { year: latest.year, value: latest.value } : null,
            earliest: earliest ? { year: earliest.year, value: earliest.value } : null,
            delta_pp: delta,
            years_covered: chart.points.length,
            sources_available: series.map((s) => familyFor(s.slug)),
          }
        : null,
      forms_filter: formsFilter,
      forms_count: formsCount,
    },
  });

  return (
    <section className="py-8">
      {/* ---- Heading ---------------------------------------------------- */}
      <header className="mb-7 max-w-3xl animate-rise">
        <div className="flex items-center gap-2">
          <Globe2
            size={20}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <h1 className="font-serif text-4xl font-semibold tracking-tight text-app sm:text-5xl">
            Rates &amp; revenue
          </h1>
        </div>
        <p className="prose-tax mt-3 text-[15px] text-muted">
          Headline{" "}
          <InlineExplain term="Statutory tax rate">statutory rates</InlineExplain>{" "}
          and long-run tax-revenue trends for every jurisdiction in your
          knowledge base.{" "}
          <span className="font-semibold text-app">Every figure is sourced.</span>
        </p>
      </header>

      {/* ---- Jurisdiction selectors ------------------------------------- */}
      {/* Two independent searchable pickers: the rates table + forms follow the
          rates jurisdiction (any with rate data on file); the revenue chart
          follows its own (any with revenue data). Type to filter by name/ISO. */}
      {countriesError ? (
        <div className="mb-7">
          <StateNote
            icon={<AlertCircle size={18} />}
            title="Couldn't load the country directory"
            detail={countriesError}
            tone="danger"
          />
        </div>
      ) : (
        <div className="mb-7 grid gap-4 sm:grid-cols-2">
          <div>
            <label
              htmlFor="rates-country"
              className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted"
            >
              <Table2 size={13} strokeWidth={2.5} aria-hidden="true" />
              Rates jurisdiction
              {!countriesLoading && (
                <span className="font-mono normal-case tracking-normal text-faint tnum">
                  ({countries.filter((c) => c.has_rates).length} with rate data)
                </span>
              )}
            </label>
            <div id="rates-country">
              <CountrySelect
                value={ratesIso2}
                onChange={setRatesIso2}
                countries={countries}
                filter={(c) => c.has_rates}
                placeholder={countriesLoading ? "Loading countries…" : "Select a country…"}
              />
            </div>
          </div>

          <div>
            <label
              htmlFor="revenue-country"
              className="mb-2.5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted"
            >
              <TrendingUp size={13} strokeWidth={2.5} aria-hidden="true" />
              Revenue jurisdiction
              {!countriesLoading && (
                <span className="font-mono normal-case tracking-normal text-faint tnum">
                  ({countries.filter((c) => c.has_revenue).length} with revenue data)
                </span>
              )}
            </label>
            <div id="revenue-country">
              <CountrySelect
                value={revenueIso2}
                onChange={setRevenueIso2}
                countries={countries}
                filter={(c) => c.has_revenue}
                placeholder={countriesLoading ? "Loading countries…" : "Select a country…"}
              />
            </div>
          </div>
        </div>
      )}

      {/* ---- Rates table ------------------------------------------------ */}
      <Card className="mb-6 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-app bg-surface-2/50 px-5 py-3.5">
          <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-app">
            <Table2
              size={18}
              strokeWidth={2.25}
              aria-hidden="true"
              className="text-primary dark:text-primary-2"
            />
            Statutory rates
            <span className="font-sans text-sm font-medium text-muted">· {ratesName}</span>
          </h2>
          <span className="flex items-center gap-2">
            {/* Follow toggle — hidden until the follows list has loaded. */}
            {followed && ratesIso2 && (
              <button
                type="button"
                onClick={() => void toggleFollow()}
                disabled={followBusy}
                aria-pressed={isFollowingRates}
                title={
                  isFollowingRates
                    ? `Unfollow ${ratesName}`
                    : `Follow ${ratesName} — law-change + news alerts`
                }
                className={[
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-0.5",
                  "font-mono text-[11px] font-semibold uppercase tracking-wide",
                  "transition-colors duration-200 disabled:cursor-not-allowed disabled:opacity-60",
                  isFollowingRates
                    ? "border-primary-2/40 bg-primary/10 text-primary-2 hover:border-danger/50 hover:text-danger"
                    : "border-app bg-surface text-muted hover:border-primary/60 hover:text-primary-2",
                ].join(" ")}
              >
                {isFollowingRates ? (
                  <BellRing size={12} strokeWidth={2.5} aria-hidden="true" />
                ) : (
                  <Bell size={12} strokeWidth={2.5} aria-hidden="true" />
                )}
                {isFollowingRates ? "Following" : "Follow"}
              </button>
            )}
            {rates && rates.length > 0 && (
              <span className="rounded-full border border-app bg-app/40 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-muted tnum">
                {rates.length} rate{rates.length === 1 ? "" : "s"}
              </span>
            )}
          </span>
        </div>

        {ratesLoading ? (
          <div className="px-5 py-6">
            <StateNote
              icon={<Loader2 size={18} className="animate-spin" />}
              title="Loading rates…"
            />
          </div>
        ) : ratesError ? (
          <div className="px-5 py-6">
            <StateNote
              icon={<AlertCircle size={18} />}
              title="Couldn't load rates"
              detail={ratesError}
              tone="danger"
            />
          </div>
        ) : !rates || rates.length === 0 ? (
          <div className="px-5 py-6">
            <StateNote
              icon={<Inbox size={18} />}
              title="No rates on file"
              detail={`Your knowledge base has no statutory-rate rows for ${ratesName}.`}
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-app text-left text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                  <th scope="col" className="px-5 py-2.5">
                    <InlineExplain term="Tax type (CIT, PIT, VAT/GST, WHT)">
                      Tax type
                    </InlineExplain>
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right">
                    <InlineExplain term="Headline statutory rate vs effective rate">
                      Rate
                    </InlineExplain>
                  </th>
                  <th scope="col" className="px-5 py-2.5 text-right">
                    Year
                  </th>
                  <th scope="col" className="px-5 py-2.5">
                    Note
                  </th>
                  <th scope="col" className="px-5 py-2.5">
                    Source
                  </th>
                </tr>
              </thead>
              <tbody>
                {rates.map((r, i) => (
                  <tr
                    key={`${r.tax_type}-${i}`}
                    className={[
                      "group border-b border-hairline last:border-0",
                      "transition-colors duration-200",
                      "hover:bg-primary/[0.06] hover:shadow-[inset_3px_0_0_0_var(--primary)]",
                    ].join(" ")}
                  >
                    <td className="px-5 py-3 align-top">
                      <div className="font-semibold text-app">{taxTypeLabel(r.tax_type)}</div>
                      <div className="mt-0.5 font-mono text-[11px] tracking-wide text-faint">
                        {r.tax_type}
                      </div>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-right align-top">
                      <span className="font-mono text-lg font-bold tracking-tight text-app tnum">
                        {pct(toNum(r.rate_pct))}
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right align-top font-mono text-[13px] text-muted tnum">
                      {toNum(r.tax_year) ?? "—"}
                    </td>
                    <td className="max-w-md px-5 py-3 align-top leading-relaxed text-muted">
                      {r.note || "—"}
                    </td>
                    <td className="px-5 py-3 align-top">
                      <SourceChip family={familyFor(r.source_slug)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ---- Revenue trend chart ---------------------------------------- */}
      <Card className="overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-app bg-surface-2/50 px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-app">
              <TrendingUp
                size={18}
                strokeWidth={2.25}
                aria-hidden="true"
                className="text-primary dark:text-primary-2"
              />
              <InlineExplain term="Tax revenue as a percentage of GDP">
                Tax revenue
              </InlineExplain>
              <span className="font-sans text-sm font-medium text-muted">
                · % of GDP · {revenueName}
              </span>
            </h2>
            {chart && (
              <p className="mt-0.5 font-mono text-[11px] tracking-wide text-faint">
                {chart.indicator}
              </p>
            )}
          </div>

          {/* Series picker (one per source family) — same metric, different
              publisher. Labelled "Source" so two toggles read as a methodology
              comparison, not two unrelated datasets. */}
          {series.length > 1 && (
            <div className="flex items-center gap-2">
              <span className="font-mono text-[10px] font-semibold uppercase tracking-[0.14em] text-faint">
                Source
              </span>
              <div role="group" aria-label="Select source series" className="flex gap-1.5">
              {series.map((s) => {
                const active = s.slug === chart?.slug;
                return (
                  <button
                    key={s.slug}
                    type="button"
                    onClick={() => setActiveSeries(s.slug)}
                    aria-pressed={active}
                    className={[
                      "inline-flex cursor-pointer items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold",
                      "transition-all duration-200",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
                      active
                        ? "border-primary-2/60 bg-primary/10 text-primary dark:text-primary-2"
                        : "border-app bg-surface text-muted hover:text-app hover:border-primary-2/40",
                    ].join(" ")}
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full ring-1 ring-black/10 dark:ring-white/15"
                      style={{
                        backgroundColor: colorFor(s.slug),
                        boxShadow: `0 0 8px -1px ${colorFor(s.slug)}`,
                      }}
                    />
                    {familyFor(s.slug)}
                  </button>
                );
              })}
              </div>
            </div>
          )}
        </div>

        <div className="p-5">
          {statsLoading ? (
            <StateNote
              icon={<Loader2 size={18} className="animate-spin" />}
              title="Loading revenue data…"
            />
          ) : statsError ? (
            <StateNote
              icon={<AlertCircle size={18} />}
              title="Couldn't load revenue data"
              detail={statsError}
              tone="danger"
            />
          ) : !chart ? (
            <StateNote
              icon={<Inbox size={18} />}
              title="No revenue series available"
              detail={`No tax-revenue (% of GDP) rows for ${revenueName} in your sources.`}
            />
          ) : (
            <>
              {/* KPI strip — big mono figures (typographic heroes) */}
              <div className="mb-5 flex flex-wrap items-end gap-x-8 gap-y-4">
                {latest && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                      Latest{" "}
                      <span className="font-mono text-faint tnum">({latest.year})</span>
                    </div>
                    <div className="font-mono text-4xl font-bold leading-none tracking-tight text-app tnum">
                      {latest.value.toFixed(1)}
                      <span className="ml-1 text-lg font-semibold text-muted">%</span>
                    </div>
                  </div>
                )}
                {delta !== null && (
                  <div>
                    <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                      Since{" "}
                      <span className="font-mono text-faint tnum">{earliest!.year}</span>
                    </div>
                    <div
                      className={[
                        "flex items-center gap-1 font-mono text-4xl font-bold leading-none tracking-tight tnum",
                        delta > 0
                          ? "text-verified"
                          : delta < 0
                          ? "text-danger"
                          : "text-app",
                      ].join(" ")}
                    >
                      {delta > 0 && (
                        <ArrowUpRight size={26} strokeWidth={2.5} aria-hidden="true" />
                      )}
                      {delta < 0 && (
                        <ArrowUpRight
                          size={26}
                          strokeWidth={2.5}
                          aria-hidden="true"
                          className="rotate-90"
                        />
                      )}
                      {delta > 0 ? "+" : ""}
                      {delta.toFixed(1)}
                      <span className="text-lg font-semibold text-muted">pp</span>
                    </div>
                  </div>
                )}
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                    Years covered
                  </div>
                  <div className="font-mono text-4xl font-bold leading-none tracking-tight text-app tnum">
                    {chart.points.length}
                  </div>
                </div>
                <div className="ml-auto flex items-center gap-2 self-center">
                  <span className="text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                    Source
                  </span>
                  <SourceChip family={familyFor(chart.slug)} />
                </div>
              </div>

              <RevenueChart
                points={chart.points}
                color={colorFor(chart.slug)}
                unit={chart.unit}
                gradId={`rev-${chart.slug}`}
              />

              <p className="mt-4 flex items-center gap-1.5 border-t border-hairline pt-3 text-xs text-muted">
                <ExternalLink size={12} aria-hidden="true" className="shrink-0" />
                <span className="font-mono tracking-wide text-faint">{prettyUnit(chart.unit)}</span>
                <span aria-hidden="true" className="text-faint">·</span>
                {chart.indicator} · via {familyFor(chart.slug)}. Hover a bar for the
                exact year value.
              </p>

              {/* Why two sources disagree — only shown when more than one family
                  reports this metric, so the IMF/OECD toggle isn't confusing. */}
              {series.length > 1 && (
                <div className="mt-3 flex items-start gap-2.5 rounded-lg border border-app bg-surface-2/40 px-3.5 py-3 text-xs text-muted">
                  <AlertCircle
                    size={14}
                    strokeWidth={2.25}
                    aria-hidden="true"
                    className="mt-0.5 shrink-0 text-primary dark:text-primary-2"
                  />
                  <p className="prose-tax">
                    <span className="font-semibold text-app">
                      IMF and OECD report different figures for the same year
                    </span>{" "}
                    — they aren&apos;t two dates, they&apos;re two definitions. The OECD&apos;s
                    standard measure folds in compulsory{" "}
                    <InlineExplain term="Social-security contributions">
                      social-security contributions
                    </InlineExplain>
                    ; the IMF&apos;s general-government series classifies them differently, and the
                    two use different data vintages. Toggle{" "}
                    <span className="font-semibold text-app">Source</span> above to compare them —
                    neither is &ldquo;wrong,&rdquo; they answer slightly different questions.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {/* ---- Forms & rules ---------------------------------------------- */}
      <Card className="mt-6 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-app bg-surface-2/50 px-5 py-3.5">
          <div>
            <h2 className="flex items-center gap-2 font-serif text-lg font-semibold text-app">
              <ScrollText
                size={18}
                strokeWidth={2.25}
                aria-hidden="true"
                className="text-primary dark:text-primary-2"
              />
              Forms &amp; rules
              <span className="font-sans text-sm font-medium text-muted">· {ratesName}</span>
            </h2>
            <p className="mt-0.5 flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-faint">
              Curated reference — issuing authority + official source. Not corroborated facts.
            </p>
          </div>

          {/* All / Forms / Rules filter toggle. */}
          {forms && formsCount > 0 && (
            <div role="group" aria-label="Filter forms and rules" className="flex gap-1.5">
              {(
                [
                  { key: "all" as const, label: "All" },
                  { key: "form" as const, label: "Forms" },
                  { key: "concept" as const, label: "Rules" },
                ]
              ).map((opt) => {
                const active = formsFilter === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setFormsFilter(opt.key)}
                    aria-pressed={active}
                    className={[
                      "inline-flex cursor-pointer items-center rounded-md border px-2.5 py-1 text-xs font-semibold",
                      "transition-all duration-200",
                      "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
                      active
                        ? "border-primary-2/60 bg-primary/10 text-primary dark:text-primary-2"
                        : "border-app bg-surface text-muted hover:text-app hover:border-primary-2/40",
                    ].join(" ")}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div>
          {formsLoading ? (
            <div className="px-5 py-6">
              <StateNote
                icon={<Loader2 size={18} className="animate-spin" />}
                title="Loading forms & rules…"
              />
            </div>
          ) : formsError ? (
            <div className="px-5 py-6">
              <StateNote
                icon={<AlertCircle size={18} />}
                title="Couldn't load forms & rules"
                detail={formsError}
                tone="danger"
              />
            </div>
          ) : !forms || formsCount === 0 ? (
            <div className="px-5 py-6">
              <StateNote
                icon={<Inbox size={18} />}
                title="No curated forms for this jurisdiction yet."
                detail={`The knowledge base has no curated forms or rules for ${ratesName}.`}
              />
            </div>
          ) : visibleFormsCount === 0 ? (
            <div className="px-5 py-6">
              <StateNote
                icon={<Inbox size={18} />}
                title="Nothing matches this filter"
                detail="Switch back to All to see every curated form and rule."
              />
            </div>
          ) : (
            <div>
              {/* Filing forms group */}
              {filingForms.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 border-b border-app bg-surface-2/30 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    <FileText size={13} strokeWidth={2.5} aria-hidden="true" />
                    Filing forms
                    <span className="font-mono text-faint tnum">({filingForms.length})</span>
                  </div>
                  {filingForms.map((f) => (
                    <FormRuleRow key={`form-${f.code}-${f.name}`} item={f} />
                  ))}
                </div>
              )}

              {/* Rules & concepts group */}
              {rulesConcepts.length > 0 && (
                <div>
                  <div className="flex items-center gap-2 border-b border-app bg-surface-2/30 px-5 py-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
                    <Scale size={13} strokeWidth={2.5} aria-hidden="true" />
                    Rules &amp; concepts
                    <span className="font-mono text-faint tnum">({rulesConcepts.length})</span>
                  </div>
                  {rulesConcepts.map((f) => (
                    <FormRuleRow key={`concept-${f.code}-${f.name}`} item={f} />
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </Card>
    </section>
  );
}
