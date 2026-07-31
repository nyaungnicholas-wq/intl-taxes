import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Newspaper,
  RefreshCw,
  ExternalLink,
  AlertCircle,
  Inbox,
  Loader2,
  Tag,
  Clock,
  Sparkles,
  ShieldCheck,
  ArrowDownWideNarrow,
  SlidersHorizontal,
  Plus,
  X,
  Star,
  FileText,
  Layers,
  Globe,
  CalendarRange,
  ListOrdered,
} from "lucide-react";
import Card from "../components/Card";
import { useAuth } from "../lib/auth";
import { usePageAssistant } from "../components/assistant/useAssistant";
import {
  getFeed,
  refreshFeed,
  feedDigest,
  adminGetFeedRubric,
  adminSetFeedRubric,
  type FeedItem,
  type FeedDigest,
  type DigestHighlight,
  type DigestCluster,
  type FeedRubric,
  type CredTier,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Self-refresh policy: if the feed is empty or stale (older than ~3h) on mount,
// kick a server-side refresh and reload so the view self-populates.
// -----------------------------------------------------------------------------
const STALE_MS = 3 * 60 * 60 * 1000; // 3 hours

// -----------------------------------------------------------------------------
// Source filter chips. "All" passes no filter; the others pass a substring that
// the backend matches against an item's `source` label.
// -----------------------------------------------------------------------------
interface SourceFilter {
  id: string;
  label: string;
  /** Substring passed to getFeed(); undefined = no filter (All). */
  query?: string;
}

const SOURCE_FILTERS: SourceFilter[] = [
  { id: "all", label: "All" },
  { id: "google", label: "Google News", query: "Google News" },
  { id: "reddit", label: "Reddit", query: "Reddit" },
  { id: "taxfoundation", label: "Tax Foundation", query: "Tax Foundation" },
];

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** True only for safe, renderable external links. */
function isHttpUrl(url: string): boolean {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Compact relative time, e.g. "3m ago", "5h ago", "2d ago". Accepts either a
 * unix epoch (seconds) or an ISO string; falls back to the raw string when it
 * can't be parsed.
 */
function relativeTime(tsSeconds: number | undefined, iso?: string): string {
  let ms: number | null = null;
  if (typeof tsSeconds === "number" && Number.isFinite(tsSeconds) && tsSeconds > 0) {
    ms = tsSeconds * 1000;
  } else if (iso) {
    const parsed = Date.parse(iso);
    if (Number.isFinite(parsed)) ms = parsed;
  }
  if (ms === null) return iso ?? "—";

  const diff = Date.now() - ms;
  if (diff < 0) return "just now";
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return "just now";
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day}d ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `${mo}mo ago`;
  return `${Math.floor(mo / 12)}y ago`;
}

/** Parse last_refresh (ISO) to epoch ms, or null. */
function parseRefresh(iso: string | null): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/** Extract a bare hostname from a URL, or null if it isn't a usable http(s) URL. */
function hostOf(url: string): string | null {
  if (!isHttpUrl(url)) return null;
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/**
 * Free Google favicon service — no key, no per-article fetch on our side. Returns
 * a 64px PNG for the given host; we render it small (rounded ~22px). Falls back to
 * the colored source dot via the img's onError handler.
 */
function faviconUrl(host: string): string {
  return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(host)}&sz=64`;
}

/**
 * Card left-accent color, keyed by the item's topic (then source family). Tasteful
 * and on-brand — used at low opacity for the 3px left bar. The full-strength color
 * also tints the topic tag. Reuses {@link sourceHint} for source-based hints.
 */
function accentColor(item: FeedItem): string {
  const topic = (item.topic || "").toLowerCase();
  // Topic-substring map (most specific first).
  if (topic.includes("transfer pricing")) return "var(--accent)";
  if (topic.includes("pillar two") || topic.includes("oecd") || topic.includes("minimum tax"))
    return "var(--primary-2)";
  if (topic.includes("vat") || topic.includes("gst")) return "var(--warn)";
  if (topic.includes("treaty")) return "var(--verified)";
  if (topic.includes("withholding")) return "var(--danger)";
  if (topic.includes("corporate")) return "var(--primary)";
  if (topic.includes("international")) return "var(--primary)";
  // Otherwise lean on the publisher hint (Reddit orange, Tax Foundation green, etc.).
  return sourceHint(item.source);
}

// -----------------------------------------------------------------------------
// News-source badge — a plain monochrome chip (NOT the tax-family SourceChip).
// A small color hint by publisher: Google News blue, Reddit orange,
// Tax Foundation green; everything else stays neutral slate.
// -----------------------------------------------------------------------------

function sourceHint(source: string): string {
  const s = source.toLowerCase();
  if (s.includes("google news")) return "var(--primary)";
  if (s.includes("reddit")) return "#FF4500";
  if (s.includes("tax foundation")) return "var(--verified)";
  return "var(--faint)";
}

/**
 * Small rounded publisher avatar. Prefers the article's own thumbnail (`image_url`)
 * when it's a safe http(s) URL; otherwise a favicon derived from the link host.
 * Both hide themselves on load error so the badge falls back to the colored dot.
 */
function PublisherAvatar({
  host,
  imageUrl,
  size = 22,
}: {
  host: string | null;
  imageUrl?: string | null;
  size?: number;
}) {
  const [failed, setFailed] = useState(false);
  const thumb = imageUrl && isHttpUrl(imageUrl) ? imageUrl : null;
  const src = thumb ?? (host ? faviconUrl(host) : null);
  if (!src || failed) return null;
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      width={size}
      height={size}
      loading="lazy"
      referrerPolicy="no-referrer"
      onError={() => setFailed(true)}
      style={{ width: size, height: size }}
      className="shrink-0 rounded-md object-cover ring-1 ring-black/10 dark:ring-white/15"
    />
  );
}

function FeedSourceBadge({
  source,
  host,
  imageUrl,
}: {
  source: string;
  host?: string | null;
  imageUrl?: string | null;
}) {
  const dot = sourceHint(source);
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <PublisherAvatar host={host ?? null} imageUrl={imageUrl} />
      <span
        className={[
          "inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-0.5",
          "font-mono text-[11px] font-medium tracking-wide whitespace-nowrap",
          "border border-app bg-surface-2 text-muted",
          "transition-colors duration-200",
        ].join(" ")}
        title={source}
      >
        <span
          aria-hidden="true"
          className="h-2 w-2 shrink-0 rounded-full ring-1 ring-black/10 dark:ring-white/15"
          style={{ backgroundColor: dot, boxShadow: `0 0 8px -1px ${dot}` }}
        />
        <span className="truncate">{source}</span>
      </span>
    </span>
  );
}

// -----------------------------------------------------------------------------
// Credibility badge — grades each item's publisher (Official → Social). Color
// runs green (high) → teal → amber → red (low). Score shown as a mono number.
// -----------------------------------------------------------------------------

function credColor(score: number): string {
  if (score >= 85) return "var(--verified)"; // green — official / newswire / trade
  if (score >= 66) return "var(--primary-2)"; // blue — media / local
  if (score >= 50) return "var(--warn)"; // amber — aggregator / unrated
  return "var(--danger)"; // red — PR wire / social
}

function CredibilityBadge({ cred }: { cred: NonNullable<FeedItem["credibility"]> }) {
  const c = credColor(cred.score);
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-[0.06em]"
      style={{
        color: c,
        borderColor: `color-mix(in srgb, ${c} 40%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${c} 12%, transparent)`,
      }}
      title={`Credibility ${cred.score}/100 — ${cred.label}: ${cred.blurb}`}
    >
      <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full" style={{ backgroundColor: c }} />
      {cred.label}
      <span className="tnum opacity-70">{cred.score}</span>
    </span>
  );
}

// -----------------------------------------------------------------------------
// One news item — bold v2 card: source badge, title as external link, mono
// relative time, summary, faint topic tag. Row-hover lift.
// -----------------------------------------------------------------------------

function FeedCard({ item, index }: { item: FeedItem; index: number }) {
  const linkable = isHttpUrl(item.url);
  const when = relativeTime(item.published_ts, item.published);
  const host = hostOf(item.url);
  const accent = accentColor(item);

  return (
    <Card
      className="group relative flex h-full animate-rise flex-col overflow-hidden p-5 pl-[1.4rem]"
      interactive={linkable}
      style={{ animationDelay: `${Math.min(index, 11) * 30}ms` }}
    >
      {/* Color-coded left accent bar — tinted by topic / source family */}
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[3px] opacity-80"
        style={{ backgroundColor: accent }}
      />

      {/* Source + time */}
      <div className="flex items-center justify-between gap-3">
        <FeedSourceBadge source={item.source} host={host} imageUrl={item.image_url} />
        <span
          className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-[11px] tracking-wide text-faint tnum"
          title={item.published}
        >
          <Clock size={11} strokeWidth={2.25} aria-hidden="true" />
          {when}
        </span>
      </div>

      {/* Credibility grade for this publisher */}
      {item.credibility && (
        <div className="mt-2">
          <CredibilityBadge cred={item.credibility} />
        </div>
      )}

      {/* Title — external link (only when safe http(s)) */}
      <h3 className="mt-3 font-display text-lg font-semibold leading-snug text-app">
        {linkable ? (
          <a
            href={item.url}
            target="_blank"
            rel="noopener noreferrer"
            title={item.url}
            className={[
              "inline-flex items-start gap-1.5 text-app no-underline hover:no-underline",
              "transition-colors duration-200 hover:text-primary dark:hover:text-primary-2",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)] rounded",
            ].join(" ")}
          >
            <span>{item.title}</span>
            <ExternalLink
              size={14}
              strokeWidth={2.25}
              aria-hidden="true"
              className="mt-1 shrink-0 text-faint transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary dark:group-hover:text-primary-2"
            />
          </a>
        ) : (
          <span>{item.title}</span>
        )}
      </h3>

      {/* Summary */}
      {item.summary && (
        <p className="mt-2 line-clamp-4 text-sm leading-relaxed text-muted">{item.summary}</p>
      )}

      {/* Topic tag — pinned to the bottom, tinted by the card's accent family */}
      {item.topic && (
        <div className="mt-auto pt-4">
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-[0.08em]"
            style={{
              color: accent,
              borderColor: `color-mix(in srgb, ${accent} 35%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${accent} 10%, transparent)`,
            }}
          >
            <Tag size={11} strokeWidth={2.25} aria-hidden="true" />
            {item.topic}
          </span>
        </div>
      )}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Loading skeleton card
// -----------------------------------------------------------------------------

function SkeletonCard() {
  return (
    <Card className="flex h-full flex-col p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="h-5 w-28 animate-pulse rounded-md bg-slate-500/15" />
        <div className="h-4 w-12 animate-pulse rounded bg-slate-500/10" />
      </div>
      <div className="mt-3 h-5 w-11/12 animate-pulse rounded bg-slate-500/15" />
      <div className="mt-2 h-5 w-3/5 animate-pulse rounded bg-slate-500/10" />
      <div className="mt-3 h-3 w-full animate-pulse rounded bg-slate-500/10" />
      <div className="mt-1.5 h-3 w-4/5 animate-pulse rounded bg-slate-500/10" />
      <div className="mt-4 h-5 w-20 animate-pulse rounded-full bg-slate-500/10" />
    </Card>
  );
}

// -----------------------------------------------------------------------------
// AI digest experience — ranked highlights + executive brief + thematic clusters,
// over a filterable window. Deterministic and useful even with zero LLM key; the
// LLM (when a key is set) only polishes the "why"/brief/cluster prose. Loads
// independently of the raw items grid and never breaks the feed on error.
// -----------------------------------------------------------------------------

type DigestWindow = "7d" | "30d";
type DigestView = "highlights" | "brief" | "clusters";

/** Mode → pill styling (live = green, degraded = amber, mock = neutral). */
function modeStyle(mode: string): React.CSSProperties {
  if (mode === "live") {
    return {
      color: "var(--verified)",
      borderColor: "color-mix(in srgb, var(--verified) 40%, transparent)",
      backgroundColor: "color-mix(in srgb, var(--verified) 12%, transparent)",
    };
  }
  if (mode === "degraded") {
    return {
      color: "var(--warn)",
      borderColor: "color-mix(in srgb, var(--warn) 40%, transparent)",
      backgroundColor: "color-mix(in srgb, var(--warn) 12%, transparent)",
    };
  }
  return {
    color: "var(--faint)",
    borderColor: "color-mix(in srgb, var(--faint) 35%, transparent)",
    backgroundColor: "color-mix(in srgb, var(--faint) 10%, transparent)",
  };
}

/** Significance → badge styling for a cluster (high = danger, medium = warn, low = faint). */
function significanceColor(sig: DigestCluster["significance"]): string {
  if (sig === "high") return "var(--danger)";
  if (sig === "medium") return "var(--warn)";
  return "var(--faint)";
}

// -----------------------------------------------------------------------------
// Small entity chip — a country or topic tag rendered under a highlight.
// -----------------------------------------------------------------------------
function EntityChip({ label, color }: { label: string; color: string }) {
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-semibold"
      style={{
        color,
        borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
        backgroundColor: `color-mix(in srgb, ${color} 10%, transparent)`,
      }}
    >
      {label}
    </span>
  );
}

// -----------------------------------------------------------------------------
// One ranked highlight card — title (external link, guarded), source + time,
// a "why it matters" line, and country/topic chips.
// -----------------------------------------------------------------------------
function HighlightCard({ h, rank }: { h: DigestHighlight; rank: number }) {
  const linkable = isHttpUrl(h.url);
  const when = relativeTime(undefined, h.published);
  const host = hostOf(h.url);

  return (
    <Card
      className="group relative flex h-full animate-rise flex-col overflow-hidden p-5 pl-[1.4rem]"
      interactive={linkable}
      style={{ animationDelay: `${Math.min(rank, 8) * 30}ms` }}
    >
      <span
        aria-hidden="true"
        className="absolute inset-y-0 left-0 w-[3px] opacity-80"
        style={{ backgroundColor: "var(--primary-2)" }}
      />

      {/* Rank + source + time */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span
            aria-hidden="true"
            className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md font-mono text-[11px] font-bold tnum"
            style={{
              color: "var(--primary-2)",
              backgroundColor: "color-mix(in srgb, var(--primary-2) 14%, transparent)",
            }}
          >
            {rank + 1}
          </span>
          <FeedSourceBadge source={h.source} host={host} />
        </div>
        <span
          className="inline-flex items-center gap-1 whitespace-nowrap font-mono text-[11px] tracking-wide text-faint tnum"
          title={h.published}
        >
          <Clock size={11} strokeWidth={2.25} aria-hidden="true" />
          {when}
        </span>
      </div>

      {/* Title — external link only when safe http(s) */}
      <h3 className="mt-3 font-display text-lg font-semibold leading-snug text-app">
        {linkable ? (
          <a
            href={h.url}
            target="_blank"
            rel="noopener noreferrer"
            title={h.url}
            className={[
              "inline-flex items-start gap-1.5 text-app no-underline hover:no-underline",
              "transition-colors duration-200 hover:text-primary dark:hover:text-primary-2",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)] rounded",
            ].join(" ")}
          >
            <span>{h.title}</span>
            <ExternalLink
              size={14}
              strokeWidth={2.25}
              aria-hidden="true"
              className="mt-1 shrink-0 text-faint transition-transform duration-200 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-primary dark:group-hover:text-primary-2"
            />
          </a>
        ) : (
          <span>{h.title}</span>
        )}
      </h3>

      {/* Why it matters */}
      {h.why && (
        <p className="mt-2.5 flex items-start gap-2 text-sm leading-relaxed text-muted">
          <Star
            size={13}
            strokeWidth={2.25}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-primary-2"
          />
          <span>
            <span className="font-semibold text-app">Why it matters:</span> {h.why}
          </span>
        </p>
      )}

      {/* Country + topic chips */}
      {(h.entities.countries.length > 0 || h.entities.topics.length > 0) && (
        <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
          {h.entities.countries.map((c) => (
            <EntityChip key={`c-${c}`} label={c} color="var(--verified)" />
          ))}
          {h.entities.topics.map((t) => (
            <EntityChip key={`t-${t}`} label={t} color="var(--primary)" />
          ))}
        </div>
      )}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// One cluster row — topic heading, significance badge, member count, summary.
// -----------------------------------------------------------------------------
function ClusterCard({ c }: { c: DigestCluster }) {
  const color = significanceColor(c.significance);
  return (
    <Card className="animate-rise p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 font-display text-base font-semibold text-app">
          <Layers size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
          {c.topic}
        </h3>
        <div className="flex items-center gap-2">
          <span
            className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide"
            style={{
              color,
              borderColor: `color-mix(in srgb, ${color} 40%, transparent)`,
              backgroundColor: `color-mix(in srgb, ${color} 12%, transparent)`,
            }}
            title={`Significance: ${c.significance}`}
          >
            {c.significance}
          </span>
          <span className="font-mono text-[11px] text-faint tnum">
            {c.item_ids.length} {c.item_ids.length === 1 ? "story" : "stories"}
          </span>
        </div>
      </div>
      {c.summary && <p className="mt-2 text-sm leading-relaxed text-muted">{c.summary}</p>}
    </Card>
  );
}

// -----------------------------------------------------------------------------
// The digest panel — filters bar (country + topic dropdowns, 7d/30d toggle,
// "Refresh digest"), tabbed views (Highlights / Brief / Clusters), mode-aware.
// -----------------------------------------------------------------------------
function DigestPanel({
  onFilters,
}: {
  /** Report the detected filter sets up so the page can register page context. */
  onFilters?: (d: FeedDigest | null) => void;
}) {
  const [digest, setDigest] = useState<FeedDigest | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [win, setWin] = useState<DigestWindow>("7d");
  const [country, setCountry] = useState<string>(""); // "" = all
  const [topic, setTopic] = useState<string>(""); // "" = all
  const [view, setView] = useState<DigestView>("highlights");

  // Guard against out-of-order responses when filters change quickly.
  const reqRef = useRef(0);

  const fetchDigest = useCallback(
    async (opts: { window: DigestWindow; country: string; topic: string }, isRefresh: boolean) => {
      const token = ++reqRef.current;
      if (isRefresh) setBusy(true);
      else setLoading(true);
      setError(null);
      try {
        const d = await feedDigest({
          window: opts.window,
          country: opts.country || undefined,
          topic: opts.topic || undefined,
        });
        if (token !== reqRef.current) return; // superseded
        setDigest(d);
        onFilters?.(d);
      } catch (err: unknown) {
        if (token !== reqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        if (token === reqRef.current) {
          setLoading(false);
          setBusy(false);
        }
      }
    },
    [onFilters],
  );

  // Reload whenever the window/country/topic changes.
  useEffect(() => {
    void fetchDigest({ window: win, country, topic }, false);
  }, [win, country, topic, fetchDigest]);

  const onRefresh = useCallback(() => {
    if (busy || loading) return;
    void fetchDigest({ window: win, country, topic }, true);
  }, [busy, loading, win, country, topic, fetchDigest]);

  const updatedAgo = digest ? relativeTime(undefined, digest.generated_at) : null;
  const countries = digest?.filters.countries ?? [];
  const topics = digest?.filters.topics ?? [];
  const highlights = digest?.highlights ?? [];
  const clusters = digest?.clusters ?? [];

  const TABS: { id: DigestView; label: string; icon: typeof Star; count?: number }[] = [
    { id: "highlights", label: "Highlights", icon: Star, count: highlights.length },
    { id: "brief", label: "Brief", icon: FileText },
    { id: "clusters", label: "Clusters", icon: Layers, count: clusters.length },
  ];

  return (
    <Card className="mt-7 animate-rise overflow-hidden p-0">
      <div className="relative p-5 sm:p-6">
        {/* Accent wash behind the eyebrow */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-px"
          style={{ background: "linear-gradient(90deg, transparent, var(--primary-2), transparent)" }}
        />

        {/* Eyebrow row: icon + label + mode pill + updated time */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="inline-flex h-7 w-7 items-center justify-center rounded-lg"
              style={{
                color: "var(--primary-2)",
                backgroundColor: "color-mix(in srgb, var(--primary-2) 14%, transparent)",
              }}
            >
              <Sparkles size={16} strokeWidth={2.25} />
            </span>
            <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
              AI digest
            </span>
            {digest && (
              <span
                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide"
                style={modeStyle(digest.mode)}
                title={
                  digest.mode === "mock"
                    ? "Deterministic summary — add an NVIDIA key for AI-written why/brief lines"
                    : digest.mode === "degraded"
                      ? "AI was tried but fell back to the deterministic summary"
                      : "AI-synthesized digest"
                }
              >
                {digest.mode}
              </span>
            )}
            {updatedAgo && (
              <span className="hidden font-mono text-[11px] tracking-wide text-faint tnum sm:inline">
                updated {updatedAgo}
              </span>
            )}
          </div>

          {/* Refresh digest */}
          <button
            type="button"
            onClick={onRefresh}
            disabled={busy || loading}
            aria-label="Refresh the AI digest"
            className={[
              "inline-flex cursor-pointer items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-semibold",
              "border border-app bg-surface text-app shadow-sm",
              "transition-all duration-200",
              "hover:border-primary/60 hover:bg-primary/10 hover:text-primary dark:hover:text-primary-2",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
              "disabled:cursor-wait disabled:opacity-70",
            ].join(" ")}
          >
            {busy ? (
              <Loader2 size={14} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
            ) : (
              <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" />
            )}
            {busy ? "Refreshing…" : "Refresh digest"}
          </button>
        </div>

        {/* Mock-mode hint — still shows the deterministic highlights below. */}
        {digest?.mode === "mock" && !loading && (
          <p className="mt-2 flex items-center gap-1.5 font-mono text-[11px] tracking-wide text-faint">
            <Sparkles size={11} strokeWidth={2.5} aria-hidden="true" />
            add an NVIDIA key in Settings for AI summaries — ranked highlights below are always live
          </p>
        )}

        {/* ---- Filters bar: country + topic dropdowns, window toggle -------- */}
        <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-hairline pt-4">
          {/* Country */}
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface-2 pl-2.5 pr-1 text-sm text-app focus-within:ring-2 focus-within:ring-primary-2">
            <Globe size={13} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
            <span className="sr-only">Filter by country</span>
            <select
              value={country}
              onChange={(e) => setCountry(e.target.value)}
              disabled={loading || busy}
              className="cursor-pointer rounded-md bg-transparent py-1.5 pr-1 text-sm font-semibold text-app focus:outline-none disabled:cursor-wait"
            >
              <option value="">All countries</option>
              {countries.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          {/* Topic */}
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface-2 pl-2.5 pr-1 text-sm text-app focus-within:ring-2 focus-within:ring-primary-2">
            <Tag size={13} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
            <span className="sr-only">Filter by topic</span>
            <select
              value={topic}
              onChange={(e) => setTopic(e.target.value)}
              disabled={loading || busy}
              className="cursor-pointer rounded-md bg-transparent py-1.5 pr-1 text-sm font-semibold text-app focus:outline-none disabled:cursor-wait"
            >
              <option value="">All topics</option>
              {topics.map((t) => (
                <option key={t} value={t}>
                  {t}
                </option>
              ))}
            </select>
          </label>

          {/* Window toggle */}
          <div
            role="group"
            aria-label="Digest window"
            className="ml-auto inline-flex items-center gap-1 rounded-lg border border-app bg-surface p-0.5"
          >
            <CalendarRange
              size={13}
              strokeWidth={2.25}
              aria-hidden="true"
              className="ml-1.5 text-faint"
            />
            {(["7d", "30d"] as DigestWindow[]).map((w) => {
              const active = win === w;
              return (
                <button
                  key={w}
                  type="button"
                  onClick={() => setWin(w)}
                  disabled={loading || busy}
                  aria-pressed={active}
                  className={[
                    "cursor-pointer rounded-md px-2.5 py-1 text-[13px] font-semibold transition-colors duration-200",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
                    "disabled:cursor-wait",
                    active
                      ? "bg-primary/10 text-primary dark:text-primary-2"
                      : "text-muted hover:text-app",
                  ].join(" ")}
                >
                  {w}
                </button>
              );
            })}
          </div>
        </div>

        {/* ---- View tabs --------------------------------------------------- */}
        <div role="tablist" aria-label="Digest views" className="mt-4 flex flex-wrap gap-2">
          {TABS.map((t) => {
            const active = view === t.id;
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setView(t.id)}
                className={[
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-3 py-1.5 text-[13px] font-semibold",
                  "transition-all duration-200",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                  active
                    ? "border-primary-2/60 bg-primary/10 text-primary dark:text-primary-2"
                    : "border-app bg-surface text-muted hover:border-primary-2/40 hover:text-app",
                ].join(" ")}
              >
                <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
                {t.label}
                {typeof t.count === "number" && (
                  <span className="font-mono text-[11px] text-faint tnum">{t.count}</span>
                )}
              </button>
            );
          })}
        </div>

        {/* ---- Body -------------------------------------------------------- */}
        <div className="mt-4">
          {loading ? (
            <div aria-busy="true" aria-label="Loading the digest">
              <div className="h-4 w-11/12 animate-pulse rounded bg-slate-500/15" />
              <div className="mt-2 h-4 w-4/5 animate-pulse rounded bg-slate-500/10" />
              <div className="mt-4 space-y-2">
                <div className="h-3 w-3/4 animate-pulse rounded bg-slate-500/10" />
                <div className="h-3 w-2/3 animate-pulse rounded bg-slate-500/10" />
                <div className="h-3 w-1/2 animate-pulse rounded bg-slate-500/10" />
              </div>
            </div>
          ) : error ? (
            <div className="flex items-start gap-2 text-sm text-muted">
              <AlertCircle
                size={16}
                strokeWidth={2.25}
                aria-hidden="true"
                className="mt-0.5 shrink-0 text-danger"
              />
              <span className="break-words">Couldn&apos;t load the digest — {error}</span>
            </div>
          ) : !digest ? null : view === "highlights" ? (
            highlights.length > 0 ? (
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {highlights.map((h, i) => (
                  <HighlightCard key={`${h.item_id}-${i}`} h={h} rank={i} />
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted">No highlights for this window and filters.</p>
            )
          ) : view === "brief" ? (
            digest.brief ? (
              <div className="prose-tax text-readable text-app">
                {digest.brief
                  .split(/\n{2,}/)
                  .filter((para) => para.trim())
                  .map((para, i) => (
                    <p key={i}>{para.trim()}</p>
                  ))}
              </div>
            ) : (
              <p className="text-sm text-muted">No brief available for this window.</p>
            )
          ) : clusters.length > 0 ? (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              {clusters.map((c, i) => (
                <ClusterCard key={`${c.topic}-${i}`} c={c} />
              ))}
            </div>
          ) : (
            <p className="text-sm text-muted">No clusters detected for this window.</p>
          )}
        </div>
      </div>
    </Card>
  );
}

// -----------------------------------------------------------------------------
// Admin: tune the credibility rubric — pin any publisher to a tier. Stored in
// the DB; takes effect on the next feed read. Collapsed by default.
// -----------------------------------------------------------------------------

type RubricAction = Parameters<typeof adminSetFeedRubric>[0];

function RubricEditor({ onApplied }: { onApplied: () => void }) {
  const [open, setOpen] = useState(false);
  const [rubric, setRubric] = useState<FeedRubric | null>(null);
  const [pub, setPub] = useState("");
  const [tier, setTier] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // Draft text for the per-tier score inputs (keyed by tier).
  const [scoreDraft, setScoreDraft] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    try {
      const r = await adminGetFeedRubric();
      setRubric(r);
      setTier((t) => t || (r.tiers.length ? r.tiers[r.tiers.length - 1].tier : ""));
      setScoreDraft(Object.fromEntries(r.tiers.map((t) => [t.tier, String(t.score)])));
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    if (open && !rubric) void load();
  }, [open, rubric, load]);

  const apply = useCallback(
    async (body: RubricAction, clearPub = false) => {
      if (busy) return;
      setBusy(true);
      setErr(null);
      try {
        const res = await adminSetFeedRubric(body);
        setRubric(res);
        setScoreDraft(Object.fromEntries(res.tiers.map((t) => [t.tier, String(t.score)])));
        if (clearPub) setPub("");
        onApplied();
      } catch (e) {
        setErr(e instanceof Error ? e.message : String(e));
      } finally {
        setBusy(false);
      }
    },
    [busy, onApplied],
  );

  const tierMeta = (key: string) => rubric?.tiers.find((t) => t.tier === key);
  const overrideEntries = Object.entries(rubric?.overrides ?? {});
  const excluded = rubric?.excluded ?? [];

  // Commit a tier-score draft if it's a valid 0–100 number that differs from current.
  const commitScore = (t: CredTier) => {
    const raw = (scoreDraft[t.tier] ?? "").trim();
    const n = Number(raw);
    if (raw === "" || !Number.isFinite(n) || n < 0 || n > 100) {
      setScoreDraft((d) => ({ ...d, [t.tier]: String(t.score) })); // revert bad input
      return;
    }
    if (n !== t.score) void apply({ action: "score", tier: t.tier, score: n });
  };

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-app bg-surface px-3 py-1.5 text-[13px] font-semibold text-muted transition-colors duration-200 hover:border-primary-2/50 hover:text-app"
      >
        <SlidersHorizontal size={13} strokeWidth={2.5} aria-hidden="true" />
        Tune credibility
        <span className="rounded bg-primary/15 px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-primary-2">
          admin
        </span>
      </button>

      {open && (
        <Card className="mt-2 animate-rise p-4">
          <p className="text-[13px] leading-relaxed text-muted">
            <span className="font-semibold text-app">Pin</span> a publisher to a tier,{" "}
            <span className="font-semibold text-app">exclude</span> it from the feed, or edit the{" "}
            <span className="font-semibold text-app">tier scores</span> themselves. Matches the
            publisher name (substring, case-insensitive); takes effect on the next refresh.
          </p>

          {/* Publisher: pin to a tier OR exclude */}
          <div className="mt-3 flex flex-wrap items-end gap-2">
            <div className="min-w-[9rem] flex-1">
              <label
                htmlFor="feed-admin-publisher"
                className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint"
              >
                Publisher
              </label>
              <input
                id="feed-admin-publisher"
                type="text"
                value={pub}
                onChange={(e) => setPub(e.target.value)}
                placeholder="e.g. stock titan, yahoo"
                className="w-full rounded-lg border border-app bg-surface-2 px-3 py-1.5 text-sm text-app placeholder:text-faint focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
              />
            </div>
            <div>
              <label
                htmlFor="feed-admin-tier"
                className="mb-1 block font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint"
              >
                Tier
              </label>
              <select
                id="feed-admin-tier"
                value={tier}
                onChange={(e) => setTier(e.target.value)}
                className="cursor-pointer rounded-lg border border-app bg-surface-2 px-3 py-1.5 text-sm font-semibold text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
              >
                {(rubric?.tiers ?? []).map((t) => (
                  <option key={t.tier} value={t.tier}>
                    {t.label} ({t.score})
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => pub.trim() && void apply({ action: "pin", publisher: pub.trim(), tier }, true)}
              disabled={busy || !pub.trim()}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-primary bg-primary px-3 py-1.5 text-sm font-semibold text-white transition-colors duration-200 hover:bg-primary-2 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? (
                <Loader2 size={14} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
              ) : (
                <Plus size={14} strokeWidth={2.5} aria-hidden="true" />
              )}
              Pin
            </button>
            <button
              type="button"
              onClick={() => pub.trim() && void apply({ action: "exclude", publisher: pub.trim() }, true)}
              disabled={busy || !pub.trim()}
              title="Hide this publisher from the feed entirely"
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-danger/50 bg-surface px-3 py-1.5 text-sm font-semibold text-danger transition-colors duration-200 hover:bg-danger/10 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <X size={14} strokeWidth={2.5} aria-hidden="true" />
              Exclude
            </button>
          </div>

          {/* Active overrides */}
          {overrideEntries.length > 0 && (
            <div className="mt-4">
              <p className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">
                Pinned publishers
              </p>
              <div className="flex flex-wrap gap-2">
                {overrideEntries.map(([p, t]) => {
                  const m = tierMeta(t);
                  return (
                    <span
                      key={p}
                      className="inline-flex items-center gap-1.5 rounded-full border border-app bg-surface-2 px-2.5 py-1 text-[12px] text-app"
                    >
                      <span className="font-semibold">{p}</span>
                      <span className="text-faint">→</span>
                      <span className="font-mono text-[11px] text-primary-2">
                        {m ? `${m.label} ${m.score}` : t}
                      </span>
                      <button
                        type="button"
                        onClick={() => void apply({ action: "unpin", publisher: p })}
                        aria-label={`Remove pin for ${p}`}
                        className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-faint hover:bg-danger/10 hover:text-danger"
                      >
                        <X size={12} strokeWidth={2.75} aria-hidden="true" />
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          {/* Excluded publishers */}
          {excluded.length > 0 && (
            <div className="mt-4">
              <p className="mb-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">
                Excluded from feed
              </p>
              <div className="flex flex-wrap gap-2">
                {excluded.map((p) => (
                  <span
                    key={p}
                    className="inline-flex items-center gap-1.5 rounded-full border border-danger/40 bg-danger/10 px-2.5 py-1 text-[12px] text-danger"
                  >
                    <span className="font-semibold">{p}</span>
                    <button
                      type="button"
                      onClick={() => void apply({ action: "include", publisher: p })}
                      aria-label={`Stop excluding ${p}`}
                      className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded hover:bg-danger/20"
                      title="Un-exclude"
                    >
                      <X size={12} strokeWidth={2.75} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* Tier scores — editable ladder */}
          {rubric && (
            <div className="mt-4 border-t border-hairline pt-3">
              <p className="mb-2 font-mono text-[10px] font-bold uppercase tracking-[0.12em] text-faint">
                Tier scores
              </p>
              <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {rubric.tiers.map((t) => {
                  const edited = t.score !== t.default_score;
                  return (
                    <div key={t.tier} className="flex items-center gap-2">
                      <span className="w-28 shrink-0 text-[13px] font-semibold text-app">{t.label}</span>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={scoreDraft[t.tier] ?? String(t.score)}
                        onChange={(e) => setScoreDraft((d) => ({ ...d, [t.tier]: e.target.value }))}
                        onBlur={() => commitScore(t)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                        }}
                        className="w-16 rounded-md border border-app bg-surface-2 px-2 py-1 text-center font-mono text-[13px] text-app tnum focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
                      />
                      {edited && (
                        <button
                          type="button"
                          onClick={() => void apply({ action: "score", tier: t.tier })}
                          title={`Reset to default (${t.default_score})`}
                          className="font-mono text-[10px] font-semibold uppercase tracking-wide text-faint hover:text-primary-2"
                        >
                          reset {t.default_score}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {err && (
            <p className="mt-3 flex items-start gap-2 text-sm text-danger">
              <AlertCircle size={14} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
              <span className="break-words">{err}</span>
            </p>
          )}
        </Card>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function FeedPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  const [items, setItems] = useState<FeedItem[] | null>(null);
  const [lastRefresh, setLastRefresh] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [activeFilter, setActiveFilter] = useState<string>("all");
  const [refreshing, setRefreshing] = useState(false);
  const [refreshNote, setRefreshNote] = useState<string | null>(null);

  // Client-side credibility controls: a minimum-score gate + a sort toggle.
  const [credMin, setCredMin] = useState<number>(0);
  const [sortByCred, setSortByCred] = useState<boolean>(false);

  // Latest digest snapshot (reported up by DigestPanel) — powers the Copilot's
  // page context so it knows what the digest is currently surfacing.
  const [digest, setDigest] = useState<FeedDigest | null>(null);

  // Guard against out-of-order responses when the user switches filters fast.
  const reqRef = useRef(0);
  // Only run the self-refresh-on-stale check once per mount.
  const selfRefreshedRef = useRef(false);

  const filterQuery = useMemo(
    () => SOURCE_FILTERS.find((f) => f.id === activeFilter)?.query,
    [activeFilter],
  );

  /** Load the feed for the current filter, update state. Returns the response. */
  const load = useCallback(
    async (source?: string) => {
      const token = ++reqRef.current;
      const res = await getFeed(source);
      if (token !== reqRef.current) return null; // superseded
      setItems(res.items);
      setLastRefresh(res.last_refresh);
      return res;
    },
    [],
  );

  // Initial load (+ self-populate when empty or stale).
  useEffect(() => {
    let cancelled = false;
    setError(null);
    setItems(null);
    (async () => {
      try {
        const res = await load(filterQuery);
        if (cancelled || !res) return;

        // Self-refresh once if there's nothing yet, or the data looks stale.
        if (!selfRefreshedRef.current) {
          const refreshedMs = parseRefresh(res.last_refresh);
          const stale = refreshedMs === null || Date.now() - refreshedMs > STALE_MS;
          if (res.count === 0 || stale) {
            selfRefreshedRef.current = true;
            try {
              await refreshFeed();
              if (!cancelled) await load(filterQuery);
            } catch {
              // A failed background refresh is non-fatal — keep whatever loaded.
            }
          }
        }
      } catch (err: unknown) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
          setItems(null);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // filterQuery changes when the user picks a different source chip.
  }, [filterQuery, load]);

  // Manual refresh button.
  const onRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    setRefreshNote(null);
    setError(null);
    try {
      const res = await refreshFeed();
      setRefreshNote(
        res.added > 0
          ? `${res.added} new ${res.added === 1 ? "item" : "items"} · ${res.count} total`
          : `Up to date · ${res.count} total`,
      );
      setLastRefresh(res.last_refresh);
      await load(filterQuery);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, [refreshing, filterQuery, load]);

  const updatedAgo = lastRefresh ? relativeTime(undefined, lastRefresh) : null;

  // Apply the credibility gate + optional sort on top of the backend's results.
  const displayItems = useMemo(() => {
    if (!items) return items;
    const gated = credMin > 0 ? items.filter((it) => (it.credibility?.score ?? 50) >= credMin) : items;
    if (sortByCred) {
      return [...gated].sort(
        (a, b) => (b.credibility?.score ?? 50) - (a.credibility?.score ?? 50),
      );
    }
    return gated;
  }, [items, credMin, sortByCred]);

  // Credibility filter presets (client-side, by minimum publisher score).
  const CRED_PRESETS: { id: string; label: string; min: number }[] = [
    { id: "all", label: "All sources", min: 0 },
    { id: "nonoise", label: "Hide PR & social", min: 50 },
    { id: "reputable", label: "Reputable", min: 66 },
    { id: "high", label: "High trust", min: 85 },
  ];

  // Register this page with the Copilot so it knows the feed + digest state.
  const topHeadlines = useMemo(
    () => (digest?.highlights ?? []).slice(0, 5).map((h) => h.title),
    [digest],
  );
  usePageAssistant({
    page: "feed",
    title: "News & digest",
    summary: digest
      ? `International-tax news feed with an AI digest (${digest.mode} mode, ${digest.window} window): ` +
        `${digest.highlights.length} ranked highlights, ${digest.clusters.length} thematic clusters. ` +
        `Also a raw "All items" list (${items?.length ?? 0} stories loaded).`
      : "International-tax news feed with an AI digest (ranked highlights, executive brief, thematic clusters) plus a raw list of all items.",
    data: {
      digestMode: digest?.mode,
      window: digest?.window,
      topHeadlines,
      clusters: (digest?.clusters ?? []).map((c) => ({
        topic: c.topic,
        significance: c.significance,
        count: c.item_ids.length,
      })),
      countries: digest?.filters.countries ?? [],
      topics: digest?.filters.topics ?? [],
      rawItemCount: items?.length ?? 0,
    },
  });

  return (
    <section className="py-10">
      {/* ---- Header ----------------------------------------------------- */}
      <header className="animate-rise">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div className="max-w-2xl">
            <div className="flex items-center gap-2.5">
              <Newspaper
                size={22}
                strokeWidth={2.25}
                aria-hidden="true"
                className="text-primary dark:text-primary-2"
              />
              <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
                Live wire
              </span>
            </div>
            <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
              International Tax Feed
            </h1>
            <p className="mt-4 text-[15px] leading-relaxed text-muted">
              The latest cross-border tax news from trusted publishers — newswires, government
              releases, and specialist tax press (Tax Foundation, Accounting Today, Thomson
              Reuters, HMRC and more). Every publisher is
              graded for <span className="font-semibold text-app">credibility</span> so you can
              filter the signal from the noise. Headlines link out to the original source — this is
              reporting, not tax advice.
            </p>
          </div>

          {/* Refresh control */}
          <div className="flex flex-col items-start gap-1.5 sm:items-end">
            <button
              type="button"
              onClick={() => void onRefresh()}
              disabled={refreshing}
              aria-label="Refresh the feed"
              className={[
                "inline-flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold",
                "border border-app bg-surface text-app shadow-sm",
                "transition-all duration-200",
                "hover:border-primary/60 hover:bg-primary/10 hover:text-primary dark:hover:text-primary-2",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                "disabled:cursor-wait disabled:opacity-70",
              ].join(" ")}
            >
              <RefreshCw
                size={15}
                strokeWidth={2.5}
                aria-hidden="true"
                className={refreshing ? "animate-spin" : ""}
              />
              {refreshing ? "Refreshing…" : "Refresh"}
            </button>
            <div className="min-h-[1.1rem] text-right font-mono text-[11px] tracking-wide text-faint tnum">
              {refreshNote ? (
                <span className="text-muted">{refreshNote}</span>
              ) : updatedAgo ? (
                <span>updated {updatedAgo}</span>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      {/* ---- AI digest experience -------------------------------------- */}
      <DigestPanel onFilters={setDigest} />

      {/* ---- All items (the raw, unranked feed list) ------------------- */}
      <div className="mt-10 flex items-center gap-2.5">
        <ListOrdered
          size={16}
          strokeWidth={2.25}
          aria-hidden="true"
          className="text-primary dark:text-primary-2"
        />
        <h2 className="text-xs font-bold uppercase tracking-[0.18em] text-muted">All items</h2>
        <span
          aria-hidden="true"
          className="h-px flex-1"
          style={{ background: "linear-gradient(90deg, var(--hairline), transparent)" }}
        />
      </div>

      {/* ---- Source filter chips --------------------------------------- */}
      <div className="mt-4">
        <div
          role="group"
          aria-label="Filter by source"
          className="flex flex-wrap gap-2"
        >
          {SOURCE_FILTERS.map((f) => {
            const active = f.id === activeFilter;
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => setActiveFilter(f.id)}
                aria-pressed={active}
                className={[
                  "inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold",
                  "transition-all duration-200",
                  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                  active
                    ? "border-primary bg-primary text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]"
                    : "border-app bg-surface text-app hover:-translate-y-0.5 hover:border-primary-2/60 hover:bg-primary/5",
                ].join(" ")}
              >
                {f.label}
              </button>
            );
          })}
          {displayItems !== null && !error && (
            <span className="ml-auto inline-flex items-center self-center rounded-full border border-app bg-app/40 px-2.5 py-0.5 font-mono text-[11px] font-semibold text-muted tnum">
              {displayItems.length} {displayItems.length === 1 ? "story" : "stories"}
            </span>
          )}
        </div>

        {/* Credibility gate + sort — grades every publisher (Official → Social). */}
        <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-hairline pt-3">
          <span className="mr-1 inline-flex items-center gap-1.5 font-mono text-[10px] font-bold uppercase tracking-[0.14em] text-faint">
            <ShieldCheck size={12} strokeWidth={2.5} aria-hidden="true" />
            Credibility
          </span>
          {CRED_PRESETS.map((p) => {
            const active = credMin === p.min;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => setCredMin(p.min)}
                aria-pressed={active}
                className={[
                  "inline-flex cursor-pointer items-center rounded-lg border px-2.5 py-1 text-[13px] font-semibold transition-all duration-200",
                  active
                    ? "border-primary-2/60 bg-primary/10 text-primary dark:text-primary-2"
                    : "border-app bg-surface text-muted hover:border-primary-2/40 hover:text-app",
                ].join(" ")}
              >
                {p.label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setSortByCred((v) => !v)}
            aria-pressed={sortByCred}
            title="Sort by publisher credibility (highest first)"
            className={[
              "ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[13px] font-semibold transition-all duration-200",
              sortByCred
                ? "border-primary-2/60 bg-primary/10 text-primary dark:text-primary-2"
                : "border-app bg-surface text-muted hover:border-primary-2/40 hover:text-app",
            ].join(" ")}
          >
            <ArrowDownWideNarrow size={13} strokeWidth={2.5} aria-hidden="true" />
            {sortByCred ? "Most credible" : "Newest"}
          </button>
        </div>

        {/* Admin: tune the credibility rubric (pin publishers to tiers). */}
        {isAdmin && <RubricEditor onApplied={() => void load(filterQuery)} />}
      </div>

      {/* ---- Body ------------------------------------------------------- */}
      {error ? (
        <Card className="mt-6 flex flex-col items-start gap-3 border-danger/40 p-5 sm:flex-row">
          <AlertCircle
            size={20}
            strokeWidth={2.25}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-danger"
          />
          <div className="min-w-0 flex-1">
            <h3 className="font-display text-lg font-semibold text-app">Couldn&apos;t load the feed</h3>
            <p className="mt-1 break-words text-sm text-muted">{error}</p>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={refreshing}
            className={[
              "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold",
              "border border-app bg-surface text-app",
              "transition-colors duration-200 hover:border-primary/60 hover:bg-primary/10",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              "disabled:cursor-wait disabled:opacity-70",
            ].join(" ")}
          >
            <RefreshCw
              size={14}
              strokeWidth={2.5}
              aria-hidden="true"
              className={refreshing ? "animate-spin" : ""}
            />
            Retry
          </button>
        </Card>
      ) : items === null ? (
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : displayItems!.length === 0 ? (
        <Card className="mt-6 flex flex-col items-center gap-3 p-10 text-center">
          <Inbox size={28} strokeWidth={1.75} aria-hidden="true" className="text-faint" />
          <div>
            <p className="font-display text-lg font-semibold text-app">
              {items.length > 0 ? "Nothing at this credibility level" : "No items yet"}
            </p>
            <p className="mt-1 text-sm text-muted">
              {items.length > 0
                ? "Loosen the credibility filter to see more stories from lower-rated publishers."
                : "Nothing in the feed for this source — hit Refresh to pull the latest."}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRefresh()}
            disabled={refreshing}
            className={[
              "mt-1 inline-flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold",
              "border border-primary/50 bg-primary/10 text-primary dark:text-primary-2",
              "transition-colors duration-200 hover:bg-primary/20",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              "disabled:cursor-wait disabled:opacity-70",
            ].join(" ")}
          >
            {refreshing ? (
              <Loader2 size={15} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
            ) : (
              <RefreshCw size={15} strokeWidth={2.5} aria-hidden="true" />
            )}
            {refreshing ? "Refreshing…" : "Refresh"}
          </button>
        </Card>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {displayItems!.map((item, i) => (
            <FeedCard key={`${item.url}-${i}`} item={item} index={i} />
          ))}
        </div>
      )}
    </section>
  );
}
