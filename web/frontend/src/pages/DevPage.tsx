import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Terminal,
  Activity,
  Database,
  Search,
  Play,
  Loader2,
  AlertTriangle,
  ShieldAlert,
  Cpu,
  HardDrive,
  MonitorCog,
  Table2,
  FileText,
  MapPin,
  Hash,
  CircleSlash,
  Lock,
  LayoutGrid,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import Card from "../components/Card";
import SourceChip from "../components/SourceChip";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  devHealth,
  devSql,
  devRetrieve,
  devCoverage,
  devQc,
  type DevHealth,
  type DevSqlResult,
  type DevRetrieveResult,
  type CoverageMatrix,
  type CoverageStatus,
  type QcReport,
} from "../lib/api";

// -----------------------------------------------------------------------------
// Dev tools — the engineer's back door (dev/admin only; nav gates the route).
// Terminal aesthetic: mono everywhere, subtle primary glow, high-contrast on the
// near-OLED dark. Three internal sections: Health · SQL · Retrieval.
// -----------------------------------------------------------------------------

type Section = "health" | "sql" | "retrieval" | "coverage";

const SECTIONS: { id: Section; label: string; Icon: typeof Activity }[] = [
  { id: "health", label: "Health", Icon: Activity },
  { id: "sql", label: "SQL", Icon: Database },
  { id: "retrieval", label: "Retrieval", Icon: Search },
  { id: "coverage", label: "Coverage", Icon: LayoutGrid },
];

/** Thousands-separated integer, locale-aware. */
function fmt(n: number): string {
  return new Intl.NumberFormat("en-US").format(n);
}

/** Short, human summary of what the active dev tool shows — feeds the assistant. */
const SECTION_SUMMARY: Record<Section, string> = {
  health: "Runtime diagnostics: mode, Python/platform, DB path, and per-table row counts.",
  sql: "A read-only SQL console (SELECT/WITH only, 200-row cap) over the knowledge-base DB.",
  retrieval:
    "A retrieval inspector showing the detected jurisdiction, structured facts, and full-text search hits for a query.",
  coverage:
    "A country × fact-type coverage matrix (corroborated / single-source / missing) plus double-check (QC) source-review findings.",
};

export default function DevPage() {
  const [section, setSection] = useState<Section>("health");

  const activeLabel =
    SECTIONS.find((s) => s.id === section)?.label ?? section;

  // Register what's on screen with the per-page assistant. Context = the active
  // dev tool; guarded so an unexpected section id still yields a safe summary.
  usePageAssistant({
    page: "dev",
    title: "Dev tools — the engine room",
    summary: `Active tool: ${activeLabel}. ${SECTION_SUMMARY[section] ?? ""}`,
    data: { section, tool: activeLabel },
  });

  return (
    <section className="py-10">
      {/* ---- Intro -------------------------------------------------------- */}
      <div className="prose-tax max-w-3xl">
        <div className="flex items-center gap-2.5">
          <Terminal
            size={22}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
            Dev tools
          </span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          The engine room
        </h1>
        <p className="mt-4 text-[15px] leading-relaxed text-muted">
          Diagnostics, a read-only SQL console, and a{" "}
          <InlineExplain term="Retrieval">retrieval</InlineExplain> inspector for
          the knowledge base — the same machinery the assistant runs on, exposed
          for debugging. Restricted to dev and admin roles.
        </p>
      </div>

      {/* ---- Section tabs ------------------------------------------------- */}
      <div
        role="tablist"
        aria-label="Dev tool section"
        className="mt-8 flex flex-wrap gap-2"
      >
        {SECTIONS.map(({ id, label, Icon }) => {
          const active = id === section;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              id={`dev-tab-${id}`}
              aria-selected={active}
              aria-controls={`dev-panel-${id}`}
              onClick={() => setSection(id)}
              className={[
                "inline-flex cursor-pointer items-center gap-2 rounded-lg border px-3.5 py-1.5",
                "font-mono text-sm font-semibold transition-all duration-200",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                active
                  ? "border-primary bg-primary text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]"
                  : "border-app bg-surface text-app hover:-translate-y-0.5 hover:border-primary-2/60 hover:bg-primary/5",
              ].join(" ")}
            >
              <Icon size={15} strokeWidth={2.25} aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </div>

      {/* ---- Active panel ------------------------------------------------- */}
      <div className="mt-6">
        {section === "health" && <HealthPanel />}
        {section === "sql" && <SqlPanel />}
        {section === "retrieval" && <RetrievalPanel />}
        {section === "coverage" && <CoveragePanel />}
      </div>
    </section>
  );
}

// =============================================================================
// HEALTH
// =============================================================================

function HealthPanel() {
  const [health, setHealth] = useState<DevHealth | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setHealth(null);
    devHealth()
      .then((h) => {
        if (!cancelled) setHealth(h);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div
      id="dev-panel-health"
      role="tabpanel"
      aria-labelledby="dev-tab-health"
      className="animate-fade"
    >
      {error ? (
        <ErrorCard title="Could not load diagnostics" message={error} />
      ) : health === null ? (
        <HealthSkeleton />
      ) : (
        <>
          {/* Runtime facts — small mono cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <FactCard
              Icon={MonitorCog}
              label="Mode"
              value={
                <span
                  className={[
                    "inline-flex items-center rounded-md px-2 py-0.5 text-sm font-bold uppercase tracking-wide ring-1",
                    health.mode === "live"
                      ? "bg-verified/15 text-verified ring-verified/40 dark:shadow-[0_0_18px_-6px_rgba(34,197,94,0.55)]"
                      : "bg-warn/15 text-warn ring-warn/40",
                  ].join(" ")}
                >
                  {health.mode}
                </span>
              }
            />
            <FactCard Icon={Cpu} label="Python" value={health.python} mono />
            <FactCard Icon={HardDrive} label="Platform" value={health.platform} mono />
            <FactCard
              Icon={Activity}
              label="Tables"
              value={fmt(Object.keys(health.tables).length)}
              mono
            />
          </div>

          {/* DB path — full width, mono, scrollable */}
          <Card className="mt-3 p-4">
            <div className="flex items-center gap-2">
              <Database size={14} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
              <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted">
                DB path
              </span>
            </div>
            <p className="mt-2 overflow-x-auto whitespace-nowrap rounded-md border border-hairline bg-app-2/60 px-3 py-2 font-mono text-[13px] text-app">
              {health.db_path}
            </p>
          </Card>

          {/* Row counts table */}
          <Card className="mt-3 overflow-hidden p-0">
            <div className="flex items-center gap-2 border-b border-hairline px-4 py-3">
              <Table2 size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
              <h2 className="font-display text-lg font-semibold text-app">Table row counts</h2>
              <span className="ml-auto font-mono text-[11px] text-faint">
                {fmt(Object.keys(health.tables).length)} tables
              </span>
            </div>
            <RowCountsTable tables={health.tables} />
          </Card>
        </>
      )}
    </div>
  );
}

function RowCountsTable({ tables }: { tables: Record<string, number | null> }) {
  const rows = useMemo(
    () =>
      Object.entries(tables).sort((a, b) => {
        // Largest first, nulls last, then name.
        const av = a[1] ?? -1;
        const bv = b[1] ?? -1;
        if (bv !== av) return bv - av;
        return a[0].localeCompare(b[0]);
      }),
    [tables],
  );

  if (rows.length === 0) {
    return <div className="px-4 py-8 text-center text-sm text-muted">No tables reported.</div>;
  }

  return (
    <div className="max-h-[28rem] overflow-auto">
      <table className="w-full border-collapse font-mono text-[13px]">
        <thead className="sticky top-0 z-10">
          <tr className="bg-surface-2">
            <th className="border-b border-app px-4 py-2 text-left text-[10px] font-bold uppercase tracking-[0.12em] text-muted">
              Table
            </th>
            <th className="border-b border-app px-4 py-2 text-right text-[10px] font-bold uppercase tracking-[0.12em] text-muted">
              Rows
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, count]) => (
            <tr
              key={name}
              className="border-b border-hairline transition-colors duration-150 last:border-0 hover:bg-primary/5"
            >
              <td className="px-4 py-2 text-app">{name}</td>
              <td
                className={[
                  "px-4 py-2 text-right tnum",
                  count === null ? "text-faint" : count === 0 ? "text-muted" : "text-app",
                ].join(" ")}
              >
                {count === null ? "—" : fmt(count)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function FactCard({
  Icon,
  label,
  value,
  mono = false,
}: {
  Icon: typeof Activity;
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}) {
  return (
    <Card className="p-4">
      <div className="flex items-center gap-2">
        <Icon size={14} strokeWidth={2.25} aria-hidden="true" className="text-muted" />
        <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted">{label}</span>
      </div>
      <div
        className={[
          "mt-2 overflow-x-auto whitespace-nowrap text-[15px] font-semibold text-app",
          mono ? "font-mono" : "",
        ].join(" ")}
      >
        {value}
      </div>
    </Card>
  );
}

function HealthSkeleton() {
  return (
    <div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <Card key={i} className="p-4">
            <div className="h-3 w-16 animate-pulse rounded bg-slate-500/15" />
            <div className="mt-3 h-5 w-24 animate-pulse rounded bg-slate-500/10" />
          </Card>
        ))}
      </div>
      <Card className="mt-3 p-4">
        <div className="h-3 w-16 animate-pulse rounded bg-slate-500/15" />
        <div className="mt-3 h-8 w-full animate-pulse rounded bg-slate-500/10" />
      </Card>
      <Card className="mt-3 p-4">
        <div className="h-5 w-40 animate-pulse rounded bg-slate-500/15" />
        <div className="mt-4 space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-5 w-full animate-pulse rounded bg-slate-500/10" />
          ))}
        </div>
      </Card>
    </div>
  );
}

// =============================================================================
// SQL — read-only console
// =============================================================================

function SqlPanel() {
  const [sql, setSql] = useState("");
  const [result, setResult] = useState<DevSqlResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);

  const run = useCallback(async () => {
    const query = sql.trim();
    if (!query || running) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await devSql(query);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [sql, running]);

  // Cmd/Ctrl+Enter to run — a console convenience.
  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void run();
      }
    },
    [run],
  );

  return (
    <div
      id="dev-panel-sql"
      role="tabpanel"
      aria-labelledby="dev-tab-sql"
      className="animate-fade"
    >
      {/* Read-only notice — make it unmistakable */}
      <div className="rule-verdict flex items-start gap-2.5 rounded-r-lg bg-surface-2/60 py-2.5 pl-4 pr-4">
        <Lock size={16} strokeWidth={2.5} aria-hidden="true" className="mt-0.5 shrink-0 text-primary-2" />
        <p className="text-[13px] leading-relaxed text-muted">
          <span className="font-semibold text-app">Read-only console.</span> Only{" "}
          <span className="font-mono text-app">SELECT</span> and{" "}
          <span className="font-mono text-app">WITH</span> statements are accepted; the server
          rejects anything that could write. Results are capped at 200 rows.
        </p>
      </div>

      {/* Editor */}
      <Card className="mt-3 overflow-hidden p-0">
        <div className="flex items-center gap-2 border-b border-hairline bg-surface-2/50 px-4 py-2">
          <Terminal size={14} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.12em] text-muted">
            query
          </span>
          <span className="ml-auto hidden font-mono text-[11px] text-faint sm:inline">
            ⌘/Ctrl + Enter to run
          </span>
        </div>
        <label htmlFor="dev-sql-input" className="sr-only">
          Read-only SQL query
        </label>
        <textarea
          id="dev-sql-input"
          ref={taRef}
          value={sql}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          rows={5}
          placeholder="SELECT ... (SELECT/WITH only)"
          className={[
            "block w-full resize-y bg-transparent px-4 py-3",
            "font-mono text-[13px] leading-relaxed text-app placeholder:text-faint",
            "focus:outline-none",
          ].join(" ")}
        />
      </Card>

      {/* Run */}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          onClick={() => void run()}
          disabled={running || sql.trim().length === 0}
          className={[
            "inline-flex cursor-pointer items-center gap-2 rounded-lg border border-primary bg-primary px-4 py-2",
            "font-mono text-sm font-bold text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]",
            "transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary-2",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
            "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:bg-primary",
          ].join(" ")}
        >
          {running ? (
            <Loader2 size={15} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
          ) : (
            <Play size={15} strokeWidth={2.5} aria-hidden="true" />
          )}
          {running ? "Running…" : "Run"}
        </button>
        {result && !error && (
          <span className="font-mono text-[11px] text-muted">
            {fmt(result.rows.length)} {result.rows.length === 1 ? "row" : "rows"} ·{" "}
            {fmt(result.columns.length)} {result.columns.length === 1 ? "column" : "columns"}
          </span>
        )}
      </div>

      {/* Error (incl. server 400 detail) */}
      {error && (
        <Card className="mt-3 flex items-start gap-3 border-danger/40 p-4">
          <ShieldAlert
            size={18}
            strokeWidth={2.25}
            aria-hidden="true"
            className="mt-0.5 shrink-0 text-danger"
          />
          <div className="min-w-0">
            <h3 className="font-display text-base font-semibold text-app">Query rejected</h3>
            <p className="mt-1 break-words font-mono text-[13px] text-danger">{error}</p>
          </div>
        </Card>
      )}

      {/* Results */}
      {result && !error && <SqlResults result={result} />}
    </div>
  );
}

function SqlResults({ result }: { result: DevSqlResult }) {
  const { columns, rows, truncated } = result;

  if (rows.length === 0) {
    return (
      <Card className="mt-3 flex items-center gap-2.5 p-5 text-sm text-muted">
        <CircleSlash size={16} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
        Query ran successfully but returned no rows.
      </Card>
    );
  }

  return (
    <Card className="mt-3 overflow-hidden p-0">
      <div className="max-h-[34rem] overflow-auto">
        <table className="w-full border-collapse font-mono text-[12.5px]">
          <thead className="sticky top-0 z-10">
            <tr className="bg-surface-2">
              {columns.map((col, i) => (
                <th
                  key={`${col}-${i}`}
                  scope="col"
                  className="whitespace-nowrap border-b border-app px-3 py-2 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-muted"
                >
                  {col}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr
                key={ri}
                className="border-b border-hairline transition-colors duration-150 last:border-0 hover:bg-primary/5"
              >
                {columns.map((_, ci) => (
                  <td
                    key={ci}
                    className="max-w-[28rem] truncate whitespace-nowrap px-3 py-1.5 text-app tnum"
                    title={cellText(row[ci])}
                  >
                    {cellNode(row[ci])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {truncated && (
        <div className="flex items-center gap-2 border-t border-hairline bg-warn/10 px-3 py-2">
          <AlertTriangle size={13} strokeWidth={2.5} aria-hidden="true" className="text-warn" />
          <span className="font-mono text-[11px] font-semibold text-warn">
            Results truncated to 200 rows.
          </span>
        </div>
      )}
    </Card>
  );
}

/** Stable text for title attribute / null handling. */
function cellText(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

/** Render a cell, styling NULL distinctly. */
function cellNode(v: unknown): React.ReactNode {
  if (v === null || v === undefined) {
    return <span className="italic text-faint">NULL</span>;
  }
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

// =============================================================================
// RETRIEVAL — debugging inspector
// =============================================================================

function RetrievalPanel() {
  const [query, setQuery] = useState("");
  const [result, setResult] = useState<DevRetrieveResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  const run = useCallback(async () => {
    const q = query.trim();
    if (!q || running) return;
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const res = await devRetrieve(q);
      setResult(res);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  }, [query, running]);

  return (
    <div
      id="dev-panel-retrieval"
      role="tabpanel"
      aria-labelledby="dev-tab-retrieval"
      className="animate-fade"
    >
      <p className="prose-tax text-[13px] leading-relaxed text-muted">
        Inspect exactly what the retrieval layer pulls for a question — the detected{" "}
        <InlineExplain term="Jurisdiction">jurisdiction</InlineExplain>, the{" "}
        <InlineExplain term="Structured facts">structured facts</InlineExplain> it
        grounds on, and the{" "}
        <InlineExplain term="Full-text search (FTS)">full-text search</InlineExplain>{" "}
        hits.
      </p>

      {/* Query bar */}
      <form
        className="mt-3 flex flex-col gap-2 sm:flex-row"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="relative flex-1">
          <Search
            size={16}
            strokeWidth={2.25}
            aria-hidden="true"
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-faint"
          />
          <label htmlFor="dev-retrieve-input" className="sr-only">
            Retrieval query
          </label>
          <input
            id="dev-retrieve-input"
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            spellCheck={false}
            placeholder="e.g. corporate tax rate in Germany"
            className={[
              "w-full rounded-lg border border-app bg-surface py-2.5 pl-9 pr-3",
              "font-mono text-[13px] text-app placeholder:text-faint",
              "transition-colors duration-200",
              "focus:border-primary-2/60 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
            ].join(" ")}
          />
        </div>
        <button
          type="submit"
          disabled={running || query.trim().length === 0}
          className={[
            "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg border border-primary bg-primary px-4 py-2.5",
            "font-mono text-sm font-bold text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]",
            "transition-all duration-200 hover:-translate-y-0.5 hover:bg-primary-2",
            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
            "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:translate-y-0 disabled:hover:bg-primary",
          ].join(" ")}
        >
          {running ? (
            <Loader2 size={15} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
          ) : (
            <Search size={15} strokeWidth={2.5} aria-hidden="true" />
          )}
          {running ? "Retrieving…" : "Inspect"}
        </button>
      </form>

      {/* Error */}
      {error && (
        <div className="mt-3">
          <ErrorCard title="Retrieval failed" message={error} />
        </div>
      )}

      {/* Empty / idle hint */}
      {!error && !result && !running && (
        <Card className="mt-4 flex items-center gap-2.5 p-5 text-sm text-muted">
          <Search size={16} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
          Enter a query above to see what the assistant retrieves.
        </Card>
      )}

      {/* Result */}
      {result && !error && <RetrievalResult result={result} />}
    </div>
  );
}

function RetrievalResult({ result }: { result: DevRetrieveResult }) {
  const factKeys = Object.keys(result.structured_facts);
  const totalFacts = factKeys.reduce(
    (a, k) => a + result.structured_facts[k].length,
    0,
  );

  return (
    <div className="mt-4 space-y-3">
      {/* Detected country */}
      <Card className="flex flex-wrap items-center gap-3 p-4">
        <div className="flex items-center gap-2">
          <MapPin size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
          <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted">
            Detected jurisdiction
          </span>
        </div>
        {result.detected_country ? (
          <span className="inline-flex items-center rounded-md bg-primary/15 px-2.5 py-1 font-mono text-sm font-bold uppercase tracking-wide text-primary ring-1 ring-primary/30 dark:text-primary-2">
            {result.detected_country}
          </span>
        ) : (
          <span className="font-mono text-sm italic text-faint">none detected</span>
        )}
      </Card>

      {/* Structured facts */}
      <Card className="overflow-hidden p-0">
        <div className="flex items-center gap-2 border-b border-hairline px-4 py-3">
          <Hash size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
          <h2 className="font-display text-lg font-semibold text-app">Structured facts</h2>
          <span className="ml-auto font-mono text-[11px] text-faint">
            {fmt(totalFacts)} {totalFacts === 1 ? "fact" : "facts"} · {fmt(factKeys.length)}{" "}
            {factKeys.length === 1 ? "key" : "keys"}
          </span>
        </div>

        {factKeys.length === 0 ? (
          <div className="flex items-center gap-2.5 px-4 py-6 text-sm text-muted">
            <CircleSlash size={16} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
            No structured facts matched this query.
          </div>
        ) : (
          <ul className="divide-y divide-hairline">
            {factKeys.map((key) => (
              <li key={key} className="px-4 py-3">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[13px] font-bold text-primary dark:text-primary-2">
                    {key}
                  </span>
                  <span className="font-mono text-[11px] text-faint">
                    {result.structured_facts[key].length}
                  </span>
                </div>
                <div className="mt-2 overflow-x-auto">
                  <table className="w-full border-collapse font-mono text-[12.5px]">
                    <thead>
                      <tr>
                        <th className="border-b border-hairline px-2 py-1.5 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                          Family
                        </th>
                        <th className="border-b border-hairline px-2 py-1.5 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                          Value
                        </th>
                        <th className="border-b border-hairline px-2 py-1.5 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                          Locator
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.structured_facts[key].map((f, i) => (
                        <tr key={i} className="align-top">
                          <td className="px-2 py-1.5">
                            <SourceChip family={f.family} />
                          </td>
                          <td className="px-2 py-1.5 font-semibold text-app tnum">{f.value}</td>
                          <td className="max-w-[22rem] px-2 py-1.5 text-muted">
                            <span className="block truncate" title={f.locator}>
                              {f.locator || "—"}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* FTS hits */}
      <Card className="overflow-hidden p-0">
        <div className="flex items-center gap-2 border-b border-hairline px-4 py-3">
          <FileText size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
          <h2 className="font-display text-lg font-semibold text-app">Full-text search hits</h2>
          <span className="ml-auto font-mono text-[11px] text-faint">
            {fmt(result.fts_hits.length)} {result.fts_hits.length === 1 ? "hit" : "hits"}
          </span>
        </div>

        {result.fts_hits.length === 0 ? (
          <div className="flex items-center gap-2.5 px-4 py-6 text-sm text-muted">
            <CircleSlash size={16} strokeWidth={2.25} aria-hidden="true" className="text-faint" />
            No full-text matches in the knowledge base.
          </div>
        ) : (
          <ul className="divide-y divide-hairline">
            {result.fts_hits.map((hit, i) => (
              <li key={`${hit.page_id}-${i}`} className="px-4 py-3">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-muted">
                  <SourceChip family={hit.source} />
                  {hit.section && (
                    <>
                      <span className="text-faint">·</span>
                      <span className="text-app">{hit.section}</span>
                    </>
                  )}
                  {hit.country && (
                    <>
                      <span className="text-faint">·</span>
                      <span className="rounded bg-surface-2 px-1.5 py-0.5 font-bold uppercase tracking-wide text-primary dark:text-primary-2">
                        {hit.country}
                      </span>
                    </>
                  )}
                  <span className="ml-auto text-faint">#{hit.page_id}</span>
                </div>
                <p className="text-readable mt-1.5 text-[13px] text-app">{hit.snippet}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// =============================================================================
// Shared
// =============================================================================

function ErrorCard({ title, message }: { title: string; message: string }) {
  return (
    <Card className="flex items-start gap-3 border-danger/40 p-5">
      <AlertTriangle
        size={20}
        strokeWidth={2.25}
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-danger"
      />
      <div className="min-w-0">
        <h3 className="font-display text-lg font-semibold text-app">{title}</h3>
        <p className="mt-1 break-words font-mono text-[13px] text-muted">{message}</p>
      </div>
    </Card>
  );
}

// =============================================================================
// COVERAGE — country × fact-key matrix + double-check (QC) findings
// =============================================================================

const CELL_STYLE: Record<CoverageStatus, string> = {
  verified: "bg-verified/20 text-verified ring-1 ring-verified/40",
  single: "bg-warn/15 text-warn ring-1 ring-warn/30",
  missing: "bg-slate-500/10 text-faint ring-1 ring-slate-500/20",
};
const CELL_MARK: Record<CoverageStatus, string> = { verified: "✓✓", single: "✓", missing: "·" };

function CoveragePanel() {
  const [matrix, setMatrix] = useState<CoverageMatrix | null>(null);
  const [qc, setQc] = useState<QcReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [m, q] = await Promise.all([devCoverage(), devQc()]);
      setMatrix(m);
      setQc(q);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="animate-fade">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <p className="prose-tax max-w-2xl text-[13px] leading-relaxed text-muted">
          Every jurisdiction × fact-type, color-coded by{" "}
          <InlineExplain term="Corroboration">corroboration</InlineExplain>. Use it
          to see exactly where the knowledge base is corroborated, single-source, or
          missing — and what the{" "}
          <InlineExplain term="Double-check (QC)">double-check (QC)</InlineExplain>{" "}
          process has flagged for review.
        </p>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-app bg-surface px-3 py-2 font-mono text-xs font-semibold text-app transition-colors hover:border-primary/60 hover:bg-primary/10 disabled:opacity-60"
        >
          <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" className={loading ? "animate-spin" : ""} />
          Refresh
        </button>
      </div>

      {error ? (
        <div className="mt-4">
          <ErrorCard title="Could not load coverage" message={error} />
        </div>
      ) : !matrix ? (
        <Card className="mt-6 flex items-center justify-center gap-3 p-12 text-muted">
          <Loader2 size={18} strokeWidth={2.25} aria-hidden="true" className="animate-spin" />
          <span className="text-sm">Computing coverage…</span>
        </Card>
      ) : (
        <>
          {/* Summary */}
          <div className="mt-5 grid grid-cols-2 gap-3 sm:grid-cols-4">
            <SummaryStat label="Jurisdictions" value={matrix.summary.countries} />
            <SummaryStat label="Fact types" value={matrix.summary.fact_keys} />
            <SummaryStat
              label="Cells present"
              value={`${matrix.summary.pct_present}%`}
              sub={`${matrix.summary.cells_present}/${matrix.summary.cells_total}`}
            />
            <SummaryStat
              label="Corroborated (≥2 src)"
              value={`${matrix.summary.pct_verified}%`}
              sub={`${matrix.summary.cells_verified} cells`}
              tone="verified"
            />
          </div>

          {/* Legend */}
          <div className="mt-4 flex flex-wrap items-center gap-3 font-mono text-[11px] text-muted">
            <span className="inline-flex items-center gap-1.5"><Cell s="verified" />Corroborated (≥2 families)</span>
            <span className="inline-flex items-center gap-1.5"><Cell s="single" />Single source</span>
            <span className="inline-flex items-center gap-1.5"><Cell s="missing" />Missing</span>
            <span className="text-faint">· ⚑ = QC flagged</span>
          </div>

          {/* Matrix */}
          <Card className="mt-4 overflow-hidden p-0">
            <div className="max-h-[34rem] overflow-auto">
              <table className="w-full border-collapse">
                <thead className="sticky top-0 z-10">
                  <tr className="bg-surface-2">
                    <th className="sticky left-0 z-20 border-b border-app bg-surface-2 px-3 py-2 text-left text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                      Country
                    </th>
                    {matrix.fact_keys.map((fk) => (
                      <th
                        key={fk}
                        title={matrix.labels[fk]}
                        className="border-b border-app px-1.5 py-2 text-center font-mono text-[9px] font-bold uppercase tracking-tight text-muted"
                      >
                        {fk.replace(/^WHT_/, "WHT·").replace(/^GLOBE_/, "P2·").replace("TREATY_NETWORK", "TREATY").replace("TP_PROFILE", "TP")}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {matrix.countries.map((row) => (
                    <tr key={row.iso} className="border-b border-hairline last:border-0 hover:bg-primary/[0.03]">
                      <td className="sticky left-0 z-10 whitespace-nowrap border-r border-hairline bg-surface px-3 py-1.5 text-[12px] text-app">
                        {row.country}
                        <span className="ml-1.5 font-mono text-[10px] text-faint">{row.present}/{matrix.fact_keys.length}</span>
                      </td>
                      {matrix.fact_keys.map((fk) => {
                        const c = row.cells[fk];
                        return (
                          <td key={fk} className="px-1 py-1 text-center">
                            <span
                              title={`${matrix.labels[fk]} — ${c.status}${c.families ? ` (${c.families} families)` : ""}${c.flagged ? " · QC flagged" : ""}`}
                              className={[
                                "inline-flex h-6 min-w-[2rem] items-center justify-center rounded font-mono text-[11px] font-bold",
                                CELL_STYLE[c.status],
                              ].join(" ")}
                            >
                              {CELL_MARK[c.status]}{c.flagged ? "⚑" : ""}
                            </span>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          {/* QC findings */}
          <QcFindingsCard qc={qc} />
        </>
      )}
    </div>
  );
}

function Cell({ s }: { s: CoverageStatus }) {
  return (
    <span className={["inline-flex h-5 w-7 items-center justify-center rounded font-mono text-[10px] font-bold", CELL_STYLE[s]].join(" ")}>
      {CELL_MARK[s]}
    </span>
  );
}

function SummaryStat({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: React.ReactNode;
  sub?: string;
  tone?: "verified";
}) {
  return (
    <Card className="p-4">
      <div className="text-[10px] font-bold uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className={["mt-1.5 font-mono text-2xl font-bold tnum", tone === "verified" ? "text-verified" : "text-app"].join(" ")}>
        {value}
      </div>
      {sub && <div className="mt-0.5 font-mono text-[11px] text-faint">{sub}</div>}
    </Card>
  );
}

function QcFindingsCard({ qc }: { qc: QcReport | null }) {
  if (!qc) return null;
  const unsupported = qc.counts?.unsupported ?? 0;
  const unclear = qc.counts?.unclear ?? 0;
  const ok = qc.counts?.ok ?? 0;

  return (
    <Card className="mt-4 overflow-hidden p-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-hairline px-4 py-3">
        <ShieldCheck size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary-2" />
        <h2 className="font-display text-lg font-semibold text-app">Double-check (QC) — LLM source review</h2>
        <span className="ml-auto font-mono text-[11px] text-faint">
          {qc.last_run ? `last run ${qc.last_run.replace("T", " ").slice(0, 16)}` : "not run yet"}
        </span>
      </div>

      {!qc.last_run ? (
        <div className="px-4 py-6 text-sm text-muted">
          The LLM source-check hasn&apos;t run yet. Run{" "}
          <code className="rounded bg-app/50 px-1 py-0.5 font-mono text-[12px] text-app">
            python scripts/qc_audit.py
          </code>{" "}
          to have the model re-read each cited source and confirm it supports the value. Deterministic
          checks (out-of-range, disagreement, stale) already run live on every answer.
        </div>
      ) : (
        <>
          <div className="flex flex-wrap gap-4 px-4 py-3 font-mono text-[12px]">
            <span className="text-verified">passed: {ok}</span>
            <span className="text-danger">source-mismatch: {unsupported}</span>
            <span className="text-warn">unclear: {unclear}</span>
          </div>
          {qc.findings.length > 0 && (
            <div className="max-h-[20rem] overflow-auto border-t border-hairline">
              <table className="w-full border-collapse font-mono text-[12px]">
                <thead className="sticky top-0 bg-surface-2">
                  <tr>
                    {["Country", "Fact", "Family", "Value", "Status", "Why"].map((h) => (
                      <th key={h} className="border-b border-app px-3 py-1.5 text-left text-[10px] font-bold uppercase tracking-wide text-muted">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {qc.findings.map((f, i) => (
                    <tr key={`${f.iso}-${f.fact_key}-${i}`} className="border-b border-hairline last:border-0">
                      <td className="px-3 py-1.5 text-app">{f.iso}</td>
                      <td className="px-3 py-1.5 text-app">{f.fact_key}</td>
                      <td className="px-3 py-1.5 text-muted">{f.family}</td>
                      <td className="px-3 py-1.5 text-app tnum">{f.value}</td>
                      <td className={["px-3 py-1.5 font-bold", f.status === "unsupported" ? "text-danger" : "text-warn"].join(" ")}>
                        {f.status}
                      </td>
                      <td className="px-3 py-1.5 text-muted">{f.note}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Card>
  );
}
