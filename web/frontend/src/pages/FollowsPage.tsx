import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Bell,
  BellRing,
  Plus,
  X,
  Loader2,
  Newspaper,
  Landmark,
  ExternalLink,
  CheckCheck,
  Inbox,
  AlertCircle,
} from "lucide-react";
import Card from "../components/Card";
import CountrySelect from "../components/CountrySelect";
import { usePageAssistant } from "../components/assistant/useAssistant";
import {
  getCountries,
  getFollows,
  followCountry,
  unfollowCountry,
  getAlerts,
  markAlertsSeen,
  JURISDICTIONS,
  type CountryInfo,
  type FollowedCountry,
  type FollowAlert,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Follows & alerts — the per-user country watchlist. Follow a jurisdiction and
// TaxLens surfaces two kinds of grounded signal for it: LAW-CHANGE (a monitored
// authority page moved, from the live source watch) and NEWS (a recent feed item
// mentions the country). Nothing is invented — an empty watchlist or a quiet week
// reads as exactly that. Marking seen clears the counters.
// -----------------------------------------------------------------------------

/** Only allow http(s) links through to an `href` — guards against javascript:,
 *  data:, and other schemes that might appear in a source `url`. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Compact date line for an alert's detected_at; falls back to the raw string. */
function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

// -----------------------------------------------------------------------------
// One alert row — law-change vs news, with its source line and (safe) link.
// -----------------------------------------------------------------------------

function AlertRow({ alert }: { alert: FollowAlert }) {
  const isLaw = alert.kind === "law-change";
  const Icon = isLaw ? Landmark : Newspaper;
  const chip = isLaw
    ? "border-primary-2/40 bg-primary/10 text-primary-2"
    : "border-app bg-surface-2 text-muted";
  return (
    <li className="rounded-lg border border-hairline bg-surface-2/40 px-3.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-app">
          <span className={["inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide", chip].join(" ")}>
            <Icon size={11} strokeWidth={2.5} aria-hidden="true" />
            {isLaw ? "Law change" : "News"}
          </span>
          <span className="text-app">{alert.name}</span>
        </span>
        {alert.detected_at && (
          <span className="font-mono text-[11px] text-faint tnum">{fmtDate(alert.detected_at)}</span>
        )}
      </div>

      {alert.title && (
        <p className="mt-1.5 text-[14px] font-semibold leading-snug text-app">{alert.title}</p>
      )}
      {alert.detail && (
        <p className="mt-1 text-readable text-[13px] leading-relaxed text-muted">{alert.detail}</p>
      )}
      {isHttpUrl(alert.url) && (
        <a
          href={alert.url}
          target="_blank"
          rel="noopener noreferrer"
          className="mt-1.5 inline-flex items-center gap-1 font-mono text-[11px] text-primary-2 hover:underline"
        >
          Open source
          <ExternalLink size={11} aria-hidden="true" />
        </a>
      )}
    </li>
  );
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function FollowsPage() {
  const [countries, setCountries] = useState<CountryInfo[]>([]);
  const [follows, setFollows] = useState<FollowedCountry[]>([]);
  const [alerts, setAlerts] = useState<FollowAlert[]>([]);
  const [pick, setPick] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Load the jurisdiction directory once for the picker; fall back to the static
  // JURISDICTIONS list so the page never hard-depends on the network.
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

  // Load the watchlist + its alerts together; both degrade to empty on error.
  const reload = useCallback(async () => {
    const [f, a] = await Promise.all([
      getFollows().catch(() => [] as FollowedCountry[]),
      getAlerts().catch(() => [] as FollowAlert[]),
    ]);
    setFollows(f);
    setAlerts(a);
  }, []);

  useEffect(() => {
    let alive = true;
    void reload().finally(() => {
      if (alive) setLoading(false);
    });
    return () => {
      alive = false;
    };
  }, [reload]);

  const followedIsos = useMemo(() => follows.map((f) => f.iso), [follows]);

  const addFollow = useCallback(async () => {
    if (!pick || busy || followedIsos.includes(pick)) return;
    setBusy(true);
    setError(null);
    try {
      await followCountry(pick);
      setPick("");
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [pick, busy, followedIsos, reload]);

  const removeFollow = useCallback(
    async (iso: string) => {
      setError(null);
      // Optimistic: drop it locally, then reconcile with the server.
      setFollows((prev) => prev.filter((f) => f.iso !== iso));
      try {
        await unfollowCountry(iso);
        await reload();
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
        await reload();
      }
    },
    [reload],
  );

  const markSeen = useCallback(async () => {
    setError(null);
    // Optimistic clear — the counters self-heal on the reload below.
    setAlerts([]);
    setFollows((prev) => prev.map((f) => ({ ...f, alert_count: 0 })));
    try {
      await markAlertsSeen();
    } catch {
      /* best-effort — reload restores the true state */
    }
    await reload();
  }, [reload]);

  const nameOf = useCallback(
    (iso: string) =>
      countryOptions.find((c) => c.iso2.toUpperCase() === iso.toUpperCase())?.name ?? iso,
    [countryOptions],
  );

  // ---- Register this page with the AI assistant --------------------------
  const summary = useMemo(() => {
    if (!follows.length) return "Follows & alerts: not following any countries yet.";
    const unseen = follows.reduce((n, f) => n + f.alert_count, 0);
    return `Follows & alerts: following ${follows.length} ${
      follows.length === 1 ? "country" : "countries"
    } (${follows.map((f) => f.iso).join(", ")}); ${unseen} unseen alert${
      unseen === 1 ? "" : "s"
    }, ${alerts.length} current.`;
  }, [follows, alerts]);

  usePageAssistant({
    page: "follows",
    title: "Follows & alerts",
    summary,
    data: {
      following: follows.map((f) => ({ iso: f.iso, name: f.name, unseen: f.alert_count })),
      alertCount: alerts.length,
    },
  });

  const totalUnseen = follows.reduce((n, f) => n + f.alert_count, 0);

  return (
    <section className="py-10">
      <header className="animate-rise">
        <div className="flex items-center gap-2.5">
          <Bell size={22} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">Watch, don&apos;t miss</span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          Follows &amp; alerts
        </h1>
        <p className="prose-tax mt-4 text-[15px] text-muted">
          Follow the jurisdictions you care about and TaxLens surfaces two grounded signals for each:{" "}
          <span className="font-semibold text-app">law changes</span> from the live source watch, and{" "}
          <span className="font-semibold text-app">news</span> from your change feed. Nothing is
          invented — a quiet week reads as a quiet week.
        </p>
      </header>

      {/* ---- Add a country ------------------------------------------------ */}
      <div className="mt-7 rounded-2xl border border-app bg-surface p-5 shadow-lg sm:p-6">
        <span className="mb-2 block font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
          Follow a country
        </span>
        <div className="grid grid-cols-1 items-start gap-3 sm:grid-cols-[minmax(0,22rem)_auto]">
          <CountrySelect
            value={pick}
            onChange={setPick}
            countries={countryOptions}
            placeholder="Search a jurisdiction to follow…"
            disabledIsos={followedIsos}
          />
          <button
            type="button"
            onClick={() => void addFollow()}
            disabled={!pick || busy || followedIsos.includes(pick)}
            className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 hover:shadow-[0_10px_30px_-8px_rgba(59,107,255,0.8)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2 disabled:cursor-not-allowed disabled:opacity-50 disabled:shadow-none"
          >
            {busy ? (
              <Loader2 size={15} strokeWidth={2.5} className="animate-spin" aria-hidden="true" />
            ) : (
              <Plus size={15} strokeWidth={2.5} aria-hidden="true" />
            )}
            Follow
          </button>
        </div>
      </div>

      {error && (
        <Card className="mt-6 flex items-start gap-3 border-danger/40 p-4">
          <AlertCircle size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-danger" />
          <span className="break-words text-sm text-muted">{error}</span>
        </Card>
      )}

      {loading ? (
        <div className="mt-10 flex items-center justify-center text-muted" role="status" aria-live="polite">
          <Loader2 size={20} className="animate-spin" aria-hidden="true" />
          <span className="ml-2 text-sm">Loading your watchlist…</span>
        </div>
      ) : (
        <div className="mt-7 grid grid-cols-1 gap-6 lg:grid-cols-2">
          {/* ---- Followed countries -------------------------------------- */}
          <div>
            <h2 className="mb-3 flex items-center gap-2 font-display text-lg font-semibold text-app">
              Following
              {follows.length > 0 && (
                <span className="rounded-full border border-app bg-surface-2 px-2 py-0.5 font-mono text-[11px] font-bold text-muted tnum">
                  {follows.length}
                </span>
              )}
            </h2>
            {follows.length === 0 ? (
              <Card className="flex items-start gap-3 p-5">
                <Inbox size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
                <div>
                  <p className="font-display text-base font-semibold text-app">No countries followed yet</p>
                  <p className="mt-1 text-readable text-[13px] text-muted">
                    Add a jurisdiction above to start watching its law changes and news.
                  </p>
                </div>
              </Card>
            ) : (
              <ul className="space-y-2">
                {follows.map((f) => (
                  <li
                    key={f.iso}
                    className="flex items-center justify-between gap-3 rounded-lg border border-app bg-surface px-3.5 py-2.5"
                  >
                    <span className="inline-flex min-w-0 items-center gap-2">
                      <span className="truncate text-sm font-semibold text-app">{nameOf(f.iso)}</span>
                      <span className="font-mono text-[10px] font-bold uppercase text-faint">{f.iso}</span>
                    </span>
                    <span className="flex shrink-0 items-center gap-2">
                      {f.alert_count > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-primary-2/40 bg-primary/10 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-wide text-primary-2 tnum">
                          <BellRing size={10} strokeWidth={2.5} aria-hidden="true" />
                          {f.alert_count > 50 ? "50+" : f.alert_count}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void removeFollow(f.iso)}
                        aria-label={`Unfollow ${nameOf(f.iso)}`}
                        title={`Unfollow ${nameOf(f.iso)}`}
                        className="cursor-pointer rounded text-faint transition-colors hover:text-danger"
                      >
                        <X size={15} strokeWidth={2.5} aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* ---- Alerts -------------------------------------------------- */}
          <div>
            <div className="mb-3 flex items-center justify-between gap-3">
              <h2 className="flex items-center gap-2 font-display text-lg font-semibold text-app">
                Alerts
                {alerts.length > 0 && (
                  <span className="rounded-full border border-app bg-surface-2 px-2 py-0.5 font-mono text-[11px] font-bold text-muted tnum">
                    {alerts.length}
                  </span>
                )}
              </h2>
              {(alerts.length > 0 || totalUnseen > 0) && (
                <button
                  type="button"
                  onClick={() => void markSeen()}
                  className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5 text-[13px] font-semibold text-muted transition-colors duration-200 hover:text-app"
                >
                  <CheckCheck size={14} strokeWidth={2.25} aria-hidden="true" />
                  Mark all seen
                </button>
              )}
            </div>
            {alerts.length === 0 ? (
              <Card className="flex items-start gap-3 p-5">
                <Bell size={18} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-muted" />
                <div>
                  <p className="font-display text-base font-semibold text-app">No alerts right now</p>
                  <p className="mt-1 text-readable text-[13px] text-muted">
                    {follows.length === 0
                      ? "Follow a country to start receiving law-change and news alerts."
                      : "Nothing new for your followed countries. This updates as sources change and news lands."}
                  </p>
                </div>
              </Card>
            ) : (
              <ul className="space-y-2">
                {alerts.map((a, i) => (
                  <AlertRow key={`${a.iso}-${a.kind}-${a.detected_at}-${i}`} alert={a} />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      <p className="measure mt-8 text-xs leading-relaxed text-faint">
        Alerts are drawn from your knowledge base&apos;s own signals — the live source watch and the
        change feed — not external monitoring. Grounded, not tax advice.
      </p>
    </section>
  );
}
