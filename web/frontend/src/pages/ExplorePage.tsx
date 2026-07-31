import { useEffect, useMemo, useState } from "react";
import {
  Globe2,
  Search,
  Check,
  AlertCircle,
  Loader2,
  Inbox,
  ChevronUp,
  ChevronDown,
  ChevronsUpDown,
  X,
} from "lucide-react";
import Card from "../components/Card";
import { getExplore } from "../lib/api";
import type { ExploreRow } from "../lib/api";

// -----------------------------------------------------------------------------
// Explore — one scannable matrix of every jurisdiction's headline rates.
// Data is a single /rates aggregate (see getExplore); each row is one country.
// Sort by any column, search by name, and toggle quick-filter chips. Every
// figure traces to the same PwC/OECD/IRS sources the rest of the app cites — the
// Browse tab has the per-country cited detail.
// -----------------------------------------------------------------------------

/** Sortable column keys — the string column (country) plus every numeric rate and the treaty flag. */
type SortKey =
  | "country"
  | "cit"
  | "vat"
  | "pit_top"
  | "wht_dividends"
  | "wht_interest"
  | "wht_royalties"
  | "us_treaty";

type SortDir = "asc" | "desc";

interface Column {
  key: SortKey;
  label: string;
  /** Short header + a fuller title for the tooltip / screen-reader context. */
  title: string;
  numeric: boolean;
}

const COLUMNS: Column[] = [
  { key: "country", label: "Country", title: "Jurisdiction", numeric: false },
  { key: "cit", label: "CIT", title: "Corporate income tax (headline)", numeric: true },
  { key: "vat", label: "VAT", title: "VAT / GST (standard rate)", numeric: true },
  { key: "pit_top", label: "PIT top", title: "Personal income tax (top rate)", numeric: true },
  { key: "wht_dividends", label: "WHT div", title: "Withholding tax — dividends", numeric: true },
  { key: "wht_interest", label: "WHT int", title: "Withholding tax — interest", numeric: true },
  { key: "wht_royalties", label: "WHT roy", title: "Withholding tax — royalties", numeric: true },
  { key: "us_treaty", label: "US treaty", title: "Has a US income-tax treaty (per IRS treaty tables)", numeric: false },
];

/** Quick-filter chips — each is an independent predicate ANDed over the rows. */
interface QuickFilter {
  id: string;
  label: string;
  test: (r: ExploreRow) => boolean;
}

const QUICK_FILTERS: QuickFilter[] = [
  { id: "cit-lt-15", label: "CIT < 15%", test: (r) => r.cit !== null && r.cit < 15 },
  { id: "no-div-wht", label: "No dividend WHT (0%)", test: (r) => r.wht_dividends === 0 },
  { id: "us-treaty", label: "Has US treaty", test: (r) => r.us_treaty },
  { id: "vat-gte-20", label: "VAT ≥ 20%", test: (r) => r.vat !== null && r.vat >= 20 },
];

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

/** Format a rate for display, dropping a trailing ".0"; blank cells read "—". */
function pct(n: number | null): string {
  if (n === null) return "—";
  return `${Number.isInteger(n) ? n : n.toFixed(2).replace(/\.?0+$/, "")}%`;
}

/** The numeric value a sort should compare for a given row + key (country sorts by name). */
function sortValue(r: ExploreRow, key: SortKey): number | string | null {
  switch (key) {
    case "country":
      return r.country;
    case "us_treaty":
      return r.us_treaty ? 1 : 0;
    default:
      return r[key];
  }
}

export default function ExplorePage() {
  const [rows, setRows] = useState<ExploreRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [query, setQuery] = useState("");
  const [active, setActive] = useState<Set<string>>(new Set());
  const [sortKey, setSortKey] = useState<SortKey>("country");
  const [sortDir, setSortDir] = useState<SortDir>("asc");

  // Fetch the whole matrix once on mount.
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    getExplore()
      .then((r) => {
        if (!cancelled) setRows(r);
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Click a header: same column flips direction; a new column starts ascending
  // (descending for the treaty flag, so "has treaty" leads).
  function onSort(key: SortKey) {
    if (key === sortKey) {
      setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir(key === "us_treaty" ? "desc" : "asc");
    }
  }

  function toggleFilter(id: string) {
    setActive((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const preds = QUICK_FILTERS.filter((f) => active.has(f.id));
    const out = rows.filter((r) => {
      if (q && !r.country.toLowerCase().includes(q)) return false;
      return preds.every((f) => f.test(r));
    });

    const dir = sortDir === "asc" ? 1 : -1;
    out.sort((a, b) => {
      const av = sortValue(a, sortKey);
      const bv = sortValue(b, sortKey);
      // Nulls (missing figures) always sort to the bottom, regardless of direction.
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (typeof av === "string" && typeof bv === "string") {
        return av.localeCompare(bv) * dir;
      }
      return ((av as number) - (bv as number)) * dir;
    });
    return out;
  }, [rows, query, active, sortKey, sortDir]);

  const anyFilter = query.trim() !== "" || active.size > 0;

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
            Explore
          </h1>
        </div>
        <p className="prose-tax mt-3 text-[15px] text-muted">
          Every jurisdiction&rsquo;s headline rates in one sortable, filterable
          table.{" "}
          <span className="font-semibold text-app">
            Rates from PwC/OECD/IRS
          </span>{" "}
          — click a country in Browse for the cited detail.
        </p>
      </header>

      {/* ---- Controls: search + quick-filter chips ---------------------- */}
      <div className="mb-4 flex flex-col gap-3">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <label className="relative w-full sm:max-w-xs">
            <span className="sr-only">Search by country name</span>
            <Search
              size={16}
              strokeWidth={2.25}
              aria-hidden="true"
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
            />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search country…"
              className={[
                "w-full rounded-lg border border-app bg-surface py-2 pl-9 pr-3 text-sm text-app",
                "placeholder:text-faint",
                "focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-primary/30",
              ].join(" ")}
            />
          </label>

          <div
            className="font-mono text-xs text-muted tnum"
            role="status"
            aria-live="polite"
          >
            Showing {filtered.length} of {rows.length}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quick filters">
          {QUICK_FILTERS.map((f) => {
            const on = active.has(f.id);
            return (
              <button
                key={f.id}
                type="button"
                onClick={() => toggleFilter(f.id)}
                aria-pressed={on}
                className={[
                  "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold",
                  "transition-colors duration-150",
                  on
                    ? "border-primary/50 bg-primary/15 text-primary-2"
                    : "border-app bg-surface text-muted hover:border-primary/40 hover:text-app",
                ].join(" ")}
              >
                {on && <Check size={12} strokeWidth={3} aria-hidden="true" />}
                {f.label}
              </button>
            );
          })}
          {anyFilter && (
            <button
              type="button"
              onClick={() => {
                setQuery("");
                setActive(new Set());
              }}
              className={[
                "inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-xs font-semibold text-faint",
                "transition-colors duration-150 hover:text-danger",
              ].join(" ")}
            >
              <X size={12} strokeWidth={2.75} aria-hidden="true" />
              Clear
            </button>
          )}
        </div>
      </div>

      {/* ---- Matrix ----------------------------------------------------- */}
      <Card className="overflow-hidden">
        {error ? (
          <div className="flex items-center gap-3 px-5 py-10 text-sm text-danger">
            <AlertCircle size={18} strokeWidth={2.25} aria-hidden="true" />
            <span>Couldn&rsquo;t load rates — {error}</span>
          </div>
        ) : loading ? (
          <div
            className="flex items-center justify-center px-5 py-16 text-muted"
            role="status"
            aria-live="polite"
          >
            <Loader2 size={20} className="animate-spin" aria-hidden="true" />
            <span className="ml-2 text-sm">Loading rates…</span>
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-5 py-16 text-center text-muted">
            <Inbox size={22} strokeWidth={2} aria-hidden="true" />
            <span className="text-sm">No jurisdictions match those filters.</span>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-app text-[11px] font-semibold uppercase tracking-[0.1em] text-muted">
                  {COLUMNS.map((col) => {
                    const isSorted = sortKey === col.key;
                    const ariaSort = isSorted
                      ? sortDir === "asc"
                        ? "ascending"
                        : "descending"
                      : "none";
                    const SortIcon = !isSorted
                      ? ChevronsUpDown
                      : sortDir === "asc"
                        ? ChevronUp
                        : ChevronDown;
                    return (
                      <th
                        key={col.key}
                        scope="col"
                        aria-sort={ariaSort}
                        title={col.title}
                        className={[
                          "px-4 py-2.5 whitespace-nowrap",
                          col.numeric ? "text-right" : "text-left",
                        ].join(" ")}
                      >
                        <button
                          type="button"
                          onClick={() => onSort(col.key)}
                          className={[
                            "inline-flex cursor-pointer items-center gap-1 rounded font-semibold uppercase tracking-[0.1em]",
                            "transition-colors duration-150 hover:text-app",
                            col.numeric ? "flex-row-reverse" : "",
                            isSorted ? "text-primary-2" : "",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40",
                          ].join(" ")}
                        >
                          <SortIcon
                            size={13}
                            strokeWidth={2.5}
                            aria-hidden="true"
                            className={isSorted ? "text-primary-2" : "text-faint"}
                          />
                          {col.label}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {filtered.map((r) => (
                  <tr
                    key={r.iso}
                    className={[
                      "group border-b border-hairline last:border-0",
                      "transition-colors duration-200",
                      "hover:bg-primary/[0.06] hover:shadow-[inset_3px_0_0_0_var(--primary)]",
                    ].join(" ")}
                  >
                    <th scope="row" className="px-4 py-3 text-left align-middle">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-primary/10 px-1.5 py-0.5 font-mono text-[10px] font-bold tracking-wide text-primary-2 tnum">
                          {r.iso}
                        </span>
                        <span className="font-semibold text-app">{r.country}</span>
                      </div>
                    </th>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-app tnum">
                      {pct(r.cit)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-app tnum">
                      {pct(r.vat)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-app tnum">
                      {pct(r.pit_top)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-muted tnum">
                      {pct(r.wht_dividends)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-muted tnum">
                      {pct(r.wht_interest)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-right align-middle font-mono text-[13px] text-muted tnum">
                      {pct(r.wht_royalties)}
                    </td>
                    <td className="px-4 py-3 text-left align-middle">
                      {r.us_treaty ? (
                        <span
                          className="inline-flex items-center gap-1 font-semibold text-verified"
                          title="Has a US income-tax treaty"
                        >
                          <Check size={14} strokeWidth={2.75} aria-hidden="true" />
                          <span className="sr-only">Yes</span>
                        </span>
                      ) : (
                        <span className="text-faint" title="No US income-tax treaty on file">
                          —<span className="sr-only">No</span>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ---- Grounded footnote ------------------------------------------ */}
      <p className="mt-4 text-xs text-muted">
        Headline rates only, aggregated from your knowledge base&rsquo;s PwC / OECD
        rate tables; US-treaty flag from the IRS treaty tables. Blank cells (
        <span className="font-mono">—</span>) have no figure on file. Open a
        country in <span className="font-semibold text-app">Browse</span> for the
        cited detail.
      </p>
    </section>
  );
}
