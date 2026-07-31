import { useEffect, useMemo, useState } from "react";
import {
  Library,
  ShieldCheck,
  FileText,
  Database,
  ExternalLink,
  Lock,
  Unlock,
  KeyRound,
  AlertCircle,
  Layers,
  Radar,
} from "lucide-react";
import Card from "../components/Card";
import SourceChip from "../components/SourceChip";
import {
  getSources,
  getSourceUpdates,
  type SourceInfo,
  type SourceUpdate,
  type SourceWatch,
} from "../lib/api";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";

// -----------------------------------------------------------------------------
// Access-model classification.
// The backend returns granular strings ("free", "free/api", "free-js-gated",
// "mixed", "paywall"); we fold them into three trust tiers per CONTRACT:
//   free   → green  (open, freely readable)
//   gated  → amber  (js-gated / mixed / partial — caution)
//   paywall→ red    (subscription required)
// -----------------------------------------------------------------------------

type AccessTier = "free" | "gated" | "paywall";

interface TierMeta {
  tier: AccessTier;
  label: string;
  Icon: typeof Unlock;
  /** Self-contained pill classes that read correctly in light & dark. */
  classes: string;
  dot: string;
}

function tierFor(accessModel: string): AccessTier {
  const m = accessModel.trim().toLowerCase();
  if (m.includes("paywall") || m.includes("subscription")) return "paywall";
  // Anything gated / partial / mixed is a caution, even if partly free.
  if (m.includes("js-gated") || m.includes("gated") || m.includes("mixed") || m.includes("partial"))
    return "gated";
  if (m.includes("free")) return "free";
  return "gated"; // unknown → caution rather than over-promising "free"
}

const TIER_META: Record<AccessTier, Omit<TierMeta, "tier">> = {
  free: {
    label: "Open access",
    Icon: Unlock,
    classes: "bg-verified/15 text-verified ring-1 ring-verified/40",
    dot: "var(--verified)",
  },
  gated: {
    label: "Partial / gated",
    Icon: KeyRound,
    classes: "bg-warn/15 text-warn ring-1 ring-warn/40",
    dot: "var(--warn)",
  },
  paywall: {
    label: "Paywalled",
    Icon: Lock,
    classes: "bg-danger/15 text-danger ring-1 ring-danger/40",
    dot: "var(--danger)",
  },
};

/** Thousands-separated integer, locale-aware. */
function fmt(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

/**
 * Compact relative time from an ISO timestamp, e.g. "3m ago", "5h ago",
 * "2d ago". Falls back to the raw string when it can't be parsed.
 */
function relativeTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const diff = Date.now() - ms;
  if (diff < 60_000) return "just now";
  const min = Math.floor(diff / 60_000);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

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

// -----------------------------------------------------------------------------
// Access-model badge — bold v2: crisp, slightly glowing pill on dark.
// -----------------------------------------------------------------------------

function AccessBadge({ accessModel }: { accessModel: string }) {
  const tier = tierFor(accessModel);
  const meta = TIER_META[tier];
  const { Icon } = meta;
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        "text-[11px] font-bold uppercase tracking-wide whitespace-nowrap",
        "transition-colors duration-200",
        meta.classes,
      ].join(" ")}
      title={`Access model: ${accessModel}`}
    >
      <Icon size={12} strokeWidth={2.5} aria-hidden="true" />
      <span>{meta.label}</span>
    </span>
  );
}

// -----------------------------------------------------------------------------
// A single counted statistic on a source card (pages / stat rows).
// Bold v2: the figure is a typographic hero — big mono, tabular.
// -----------------------------------------------------------------------------

function StatCell({
  Icon,
  value,
  label,
}: {
  Icon: typeof FileText;
  value: number;
  label: string;
}) {
  const empty = value === 0;
  return (
    <div>
      <div className="flex items-center gap-1.5">
        <Icon
          size={13}
          strokeWidth={2.25}
          aria-hidden="true"
          className={empty ? "text-faint" : "text-primary-2"}
        />
        <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted">{label}</span>
      </div>
      <div
        className={[
          "mt-1 font-mono text-2xl font-semibold leading-none tnum",
          empty ? "text-faint" : "text-app",
        ].join(" ")}
      >
        {fmt(value)}
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Live updates — law-change watch panel. Shows the watcher's coverage
// (how many source URLs it polls, when it last ran) and any recently
// detected changes. Deliberately error-resilient: if the endpoint fails,
// the panel degrades to a quiet note and never breaks the page.
// -----------------------------------------------------------------------------

function UpdateRow({ update }: { update: SourceUpdate }) {
  const linkable = isHttpUrl(update.url);
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1.5 border-t border-hairline py-3 first:border-t-0 first:pt-0 last:pb-0">
      {/* Country pill — mono ISO code, or a muted dash when unattributed. */}
      <span
        className={[
          "mt-0.5 inline-flex min-w-[2.75rem] items-center justify-center rounded-md px-2 py-1",
          "font-mono text-[11px] font-bold uppercase tracking-wide",
          update.country_iso
            ? "bg-primary/10 text-primary ring-1 ring-primary/30 dark:text-primary-2"
            : "bg-app-2/60 text-faint ring-1 ring-black/10 dark:ring-white/15",
        ].join(" ")}
        title={update.country_iso ? `Country: ${update.country_iso}` : "Country not attributed"}
      >
        {update.country_iso ?? "—"}
      </span>

      <div className="min-w-0 flex-1">
        <p className="text-sm leading-relaxed text-app">
          {update.authority && (
            <span className="font-semibold">{update.authority} — </span>
          )}
          {update.note}
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-faint">
          <time dateTime={update.detected_at} title={update.detected_at}>
            {relativeTime(update.detected_at)}
          </time>
          {linkable && (
            <>
              <span aria-hidden="true">·</span>
              <a
                href={update.url}
                target="_blank"
                rel="noreferrer noopener"
                className="inline-flex items-center gap-1 font-medium text-primary no-underline hover:underline dark:text-primary-2"
                title={update.url}
              >
                <span>View source</span>
                <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
              </a>
            </>
          )}
        </p>
      </div>
    </li>
  );
}

function LiveUpdatesPanel() {
  const [watch, setWatch] = useState<SourceWatch | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getSourceUpdates()
      .then((w) => {
        if (!cancelled) setWatch(w);
      })
      .catch(() => {
        // Error-resilient by design — the watcher is an enhancement, not a
        // dependency. Degrade to a quiet note rather than an error card.
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const loading = watch === null && !failed;
  const updates = watch?.updates ?? [];

  return (
    <Card className="mt-6 p-5" role="region" aria-labelledby="live-updates-heading">
      {/* Header: title + watcher status */}
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <div className="flex items-center gap-2.5">
          <span className="relative flex h-2.5 w-2.5" aria-hidden="true">
            <span
              className={[
                "absolute inline-flex h-full w-full rounded-full",
                failed ? "" : "animate-ping opacity-60",
              ].join(" ")}
              style={{ backgroundColor: failed ? "var(--warn)" : "var(--verified)" }}
            />
            <span
              className="relative inline-flex h-2.5 w-2.5 rounded-full"
              style={{ backgroundColor: failed ? "var(--warn)" : "var(--verified)" }}
            />
          </span>
          <Radar
            size={18}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <h2 id="live-updates-heading" className="font-display text-lg font-semibold text-app">
            Live updates — law-change watch
          </h2>
        </div>

        {watch && (
          <p className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-muted">
            <span>
              Watching{" "}
              <span className="font-mono font-semibold text-app tnum">{fmt(watch.watched)}</span>{" "}
              sources
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Last checked{" "}
              {watch.last_checked ? (
                <time dateTime={watch.last_checked} title={watch.last_checked}>
                  {relativeTime(watch.last_checked)}
                </time>
              ) : (
                "never"
              )}
            </span>
          </p>
        )}
      </div>

      {/* Body */}
      <div className="mt-4" role="status" aria-live="polite">
        {loading ? (
          <div className="space-y-2.5" aria-label="Loading live updates">
            <div className="h-4 w-2/3 animate-pulse rounded bg-slate-500/15" />
            <div className="h-4 w-1/2 animate-pulse rounded bg-slate-500/10" />
          </div>
        ) : failed ? (
          <p className="flex items-start gap-2 text-sm text-muted">
            <AlertCircle
              size={16}
              strokeWidth={2.25}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-warn"
            />
            <span>
              The law-change watcher is unavailable right now. The knowledge base below is
              unaffected.
            </span>
          </p>
        ) : updates.length === 0 ? (
          <p className="text-sm text-muted">
            Watching{" "}
            <span className="font-mono font-semibold text-app tnum">
              {fmt(watch?.watched ?? 0)}
            </span>{" "}
            sources — no changes detected yet.
          </p>
        ) : (
          <ul className="list-none divide-y-0 p-0">
            {updates.map((u, i) => (
              <UpdateRow key={`${u.url}-${u.detected_at}-${i}`} update={u} />
            ))}
          </ul>
        )}
      </div>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Source card — bold v2: sharp, high-contrast, hover-lift, big mono figures.
// -----------------------------------------------------------------------------

function SourceCard({ source, index }: { source: SourceInfo; index: number }) {
  const linkable = isHttpUrl(source.url);
  return (
    <Card
      className="group flex h-full animate-rise flex-col p-5"
      interactive
      style={{ animationDelay: `${Math.min(index, 11) * 35}ms` }}
    >
      {/* Family + access model */}
      <div className="flex items-start justify-between gap-3">
        <SourceChip family={source.family} />
        <AccessBadge accessModel={source.access_model} />
      </div>

      {/* Name + raw access model string */}
      <div className="mt-3.5">
        <h3 className="font-display text-xl font-semibold leading-snug text-app">{source.name}</h3>
        <p className="mt-1 font-mono text-[11px] tracking-wide text-faint">
          {source.slug} · {source.access_model}
        </p>
      </div>

      {/* Counts — typographic hero figures */}
      <div className="mt-4 grid grid-cols-2 gap-4 rounded-lg border border-hairline bg-app-2/60 px-4 py-3.5">
        <StatCell Icon={FileText} value={source.pages} label="Pages" />
        <StatCell Icon={Database} value={source.stat_rows} label="Stat rows" />
      </div>

      {/* Link out — pinned to the bottom for a clean grid. Only render a live
          anchor for safe http(s) urls; otherwise show a disabled affordance. */}
      {linkable ? (
        <a
          href={source.url}
          target="_blank"
          rel="noreferrer noopener"
          className={[
            "mt-auto pt-4 inline-flex cursor-pointer items-center justify-center gap-1.5",
            "rounded-lg border border-app bg-app-2/40 px-3 py-2.5 text-sm font-semibold",
            "text-primary dark:text-primary-2 no-underline hover:no-underline",
            "transition-all duration-200 hover:border-primary/60 hover:bg-primary/10",
          ].join(" ")}
          title={source.url}
        >
          <span>Visit source</span>
          <ExternalLink
            size={14}
            strokeWidth={2.25}
            aria-hidden="true"
            className="transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
          />
        </a>
      ) : (
        <div
          className={[
            "mt-auto pt-4 inline-flex items-center justify-center gap-1.5",
            "rounded-lg border border-app bg-app-2/40 px-3 py-2.5 text-sm font-semibold",
            "text-faint",
          ].join(" ")}
          title="No linkable source URL"
        >
          <span>No source link</span>
        </div>
      )}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Loading skeleton
// -----------------------------------------------------------------------------

function SkeletonCard() {
  return (
    <Card className="flex h-full flex-col p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="h-5 w-16 animate-pulse rounded-md bg-slate-500/15" />
        <div className="h-6 w-24 animate-pulse rounded-full bg-slate-500/15" />
      </div>
      <div className="mt-3.5 h-6 w-3/4 animate-pulse rounded bg-slate-500/15" />
      <div className="mt-2 h-3 w-1/2 animate-pulse rounded bg-slate-500/10" />
      <div className="mt-4 h-[68px] animate-pulse rounded-lg bg-slate-500/10" />
      <div className="mt-4 h-10 animate-pulse rounded-lg bg-slate-500/10" />
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function SourcesPage() {
  const [sources, setSources] = useState<SourceInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSources(null);
    getSources()
      .then((rows) => {
        if (!cancelled) setSources(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Knowledge-base totals for the KPI strip.
  const totals = useMemo(() => {
    const list = sources ?? [];
    return {
      sources: list.length,
      pages: list.reduce((a, s) => a + s.pages, 0),
      statRows: list.reduce((a, s) => a + s.stat_rows, 0),
      families: new Set(
        list.map((s) => (s.family ?? "").trim().toLowerCase()).filter(Boolean),
      ).size,
    };
  }, [sources]);

  // Distinct source families currently on screen — surfaced to the assistant so
  // the dock/inline-explain can reason about which authorities back the answers.
  const familyNames = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of sources ?? []) {
      const fam = (s.family ?? "").trim();
      const key = fam.toLowerCase();
      if (key && !seen.has(key)) seen.set(key, fam);
    }
    return Array.from(seen.values());
  }, [sources]);

  // Register what's on screen with the per-page AI assistant (contract §8).
  // Guarded: while `sources` is null (loading) or on error we still register a
  // useful, deterministic summary so the Copilot dock works with zero data.
  usePageAssistant({
    page: "sources",
    title: "Knowledge base — the vetted authorities",
    summary: error
      ? "The source list failed to load."
      : sources === null
        ? "Loading the vetted source authorities…"
        : `${fmt(totals.sources)} sources across ${fmt(totals.families)} independent families` +
          `, ${fmt(totals.pages)} indexed pages and ${fmt(totals.statRows)} statistic rows.` +
          (familyNames.length ? ` Families: ${familyNames.join(", ")}.` : "") +
          " A figure is Corroborated only when two or more independent secondary sources agree.",
    data: {
      loading: sources === null && !error,
      error,
      totals,
      families: familyNames,
      sources: (sources ?? []).map((s) => ({
        slug: s.slug,
        name: s.name,
        family: s.family,
        access_model: s.access_model,
        pages: s.pages,
        stat_rows: s.stat_rows,
      })),
    },
  });

  return (
    <section className="py-10">
      {/* ---- Intro -------------------------------------------------------- */}
      <div className="max-w-3xl">
        <div className="flex items-center gap-2.5">
          <Library
            size={22}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
            Knowledge base
          </span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          The vetted authorities
        </h1>
        <p className="prose-tax mt-4 text-[15px] leading-relaxed text-muted">
          Every answer is grounded in this set of authorities — PwC, EY, OECD, IMF, the World Bank
          and others, spanning{" "}
          <InlineExplain term="Primary source">primary</InlineExplain>,{" "}
          <InlineExplain term="Secondary source">secondary</InlineExplain> and{" "}
          <InlineExplain term="Statistical source">statistical</InlineExplain> tiers. Nothing is
          invented and nothing comes from the open web.
        </p>

        {/* Corroboration principle — verdict treatment (left accent rule). */}
        <div className="mt-5 rule-verdict rounded-r-lg bg-surface-2/60 py-3 pl-4 pr-4">
          <p className="prose-tax flex items-start gap-2.5 text-[15px] leading-relaxed text-muted">
            <ShieldCheck
              size={18}
              strokeWidth={2.5}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-verified"
            />
            <span>
              <span className="font-semibold text-app">Corroboration is the rule.</span> A figure is
              marked{" "}
              <span className="font-semibold text-verified glow-verified-text">
                <InlineExplain term="Corroborated">Corroborated</InlineExplain>
              </span>{" "}
              when{" "}
              <span className="font-semibold text-app">
                two or more{" "}
                <InlineExplain term="Independent secondary sources">
                  independent secondary sources
                </InlineExplain>
              </span>{" "}
              agree — not verified against{" "}
              <InlineExplain term="Primary law">primary law</InlineExplain>. A lone source is flagged
              as a{" "}
              <InlineExplain term="Single-source caution">single-source caution</InlineExplain> —
              never presented as settled fact.
            </span>
          </p>
        </div>
      </div>

      {/* ---- KPI stat cards ----------------------------------------------- */}
      {!error && (
        <div className="mt-8 grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            Icon={Library}
            value={sources ? fmt(totals.sources) : "—"}
            label="Sources"
            ready={sources !== null}
          />
          <KpiCard
            Icon={Layers}
            value={sources ? fmt(totals.families) : "—"}
            label="Independent families"
            ready={sources !== null}
            accent
          />
          <KpiCard
            Icon={FileText}
            value={sources ? fmt(totals.pages) : "—"}
            label="Indexed pages"
            ready={sources !== null}
          />
          <KpiCard
            Icon={Database}
            value={sources ? fmt(totals.statRows) : "—"}
            label="Statistic rows"
            ready={sources !== null}
          />
        </div>
      )}

      {/* ---- Live updates — law-change watch ------------------------------ */}
      <LiveUpdatesPanel />

      {/* ---- Access legend ------------------------------------------------ */}
      <div className="mt-7 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
        <span className="font-bold uppercase tracking-[0.12em] text-muted">Access model</span>
        <LegendDot color="var(--verified)" label="Open access" />
        <LegendDot color="var(--warn)" label="Partial / gated" />
        <LegendDot color="var(--danger)" label="Paywalled" />
      </div>

      {/* ---- Grid --------------------------------------------------------- */}
      {error ? (
        <Card className="mt-6 flex items-start gap-3 border-danger/40 p-5">
          <AlertCircle
            size={20}
            strokeWidth={2.25}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-danger"
          />
          <div>
            <h3 className="font-display text-lg font-semibold text-app">Could not load sources</h3>
            <p className="mt-1 text-sm text-muted">{error}</p>
          </div>
        </Card>
      ) : (
        <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {sources === null
            ? Array.from({ length: 8 }).map((_, i) => <SkeletonCard key={i} />)
            : sources.map((s, i) => <SourceCard key={s.slug} source={s} index={i} />)}
          {sources !== null && sources.length === 0 && (
            <Card className="col-span-full p-8 text-center text-muted">
              No sources are registered in the knowledge base yet.
            </Card>
          )}
        </div>
      )}
    </section>
  );
}

// -----------------------------------------------------------------------------
// Small presentational helpers
// -----------------------------------------------------------------------------

/** Bold v2 KPI stat card — big mono figure as the typographic hero. */
function KpiCard({
  Icon,
  value,
  label,
  ready,
  accent = false,
}: {
  Icon: typeof Library;
  value: string;
  label: string;
  ready: boolean;
  accent?: boolean;
}) {
  return (
    <div
      className={[
        "relative overflow-hidden rounded-xl border bg-surface px-4 py-4 shadow-sm",
        "transition-colors duration-200",
        accent ? "border-primary/40" : "border-app",
      ].join(" ")}
    >
      {/* Accent glow wash for the verified-families KPI. */}
      {accent && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -right-6 -top-8 h-24 w-24 rounded-full bg-primary/15 blur-2xl"
        />
      )}
      <div className="relative flex items-center gap-2">
        <Icon
          size={15}
          strokeWidth={2.25}
          aria-hidden="true"
          className={accent ? "text-primary dark:text-primary-2" : "text-muted"}
        />
        <span className="text-[10px] font-bold uppercase tracking-[0.12em] text-muted">
          {label}
        </span>
      </div>
      <div
        className={[
          "relative mt-2 font-mono text-3xl font-semibold leading-none tnum sm:text-4xl",
          ready ? "text-app" : "text-faint",
          accent ? "dark:text-primary-2" : "",
        ].join(" ")}
      >
        {value}
      </div>
    </div>
  );
}

function LegendDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="h-2.5 w-2.5 rounded-full ring-1 ring-black/10 dark:ring-white/15"
        style={{ backgroundColor: color, boxShadow: `0 0 8px -1px ${color}` }}
      />
      <span>{label}</span>
    </span>
  );
}
