// -----------------------------------------------------------------------------
// TaxLens multi-agent TEAM view (contract V3).
//
// Renders the roster of specialist agents that ran CONCURRENTLY on the backend
// for one goal, then the single synthesized answer they produced. Each agent is
// one row: an icon per kind, its role, a status pill (a spinner while the team
// is still working, then done / skipped / error), a one-line summary, and how
// long it took (ms). Above the roster: a mode chip (live / degraded / mock) and
// an "N agents collaborated" count. Below: the synthesized `answer` in
// `.prose-tax` with href-guarded citation chips.
//
// Pure presentation, and DEFENSIVE by construction — it NEVER throws. Every
// field is treated as possibly-absent (a partial / malformed result still
// renders), so a backend hiccup degrades to a friendly, incomplete card rather
// than a crash. Token-styled, accessible, and reduced-motion aware (the spinner
// is gated behind `motion-safe:`).
// -----------------------------------------------------------------------------

import {
  Search,
  ShieldCheck,
  ArrowLeftRight,
  Workflow,
  Newspaper,
  Image as ImageIcon,
  PenLine,
  Users,
  Bot,
  Loader2,
  CheckCircle2,
  MinusCircle,
  AlertTriangle,
  Wifi,
  FlaskConical,
} from "lucide-react";
import type { AgentTeamResult, TeamAgent } from "../../lib/api";

/** Only allow http(s) links to render as anchors (never javascript:/data:). */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Pick an icon for an agent. We key primarily off the agent's `name` (research,
 * corroboration, treaty, scenario, news, vision, writer) and fall back to its
 * `kind` — a deterministic specialist (Bot) vs an LLM writer (PenLine).
 */
function agentIcon(agent: Partial<TeamAgent>): typeof Search {
  const name = (agent.name ?? "").toLowerCase();
  if (name.includes("research")) return Search;
  if (name.includes("corrobor")) return ShieldCheck;
  if (name.includes("treaty")) return ArrowLeftRight;
  if (name.includes("scenario")) return Workflow;
  if (name.includes("news") || name.includes("digest")) return Newspaper;
  if (name.includes("vision") || name.includes("image")) return ImageIcon;
  if (name.includes("writer") || name.includes("synth")) return PenLine;
  return agent.kind === "llm" ? PenLine : Bot;
}

/** The four visual states a roster row can be in. */
type RowStatus = "running" | "done" | "skipped" | "error";

/** Compact status pill for one agent row. While `loading` the pill spins. */
function StatusPill({ status }: { status: RowStatus }) {
  const config: Record<
    RowStatus,
    { Icon: typeof CheckCircle2; label: string; classes: string; spin?: boolean }
  > = {
    running: {
      Icon: Loader2,
      label: "Working",
      classes: "bg-primary/15 text-primary-2 ring-primary/40",
      spin: true,
    },
    done: {
      Icon: CheckCircle2,
      label: "Done",
      classes: "bg-verified/15 text-verified ring-verified/40",
    },
    skipped: {
      Icon: MinusCircle,
      label: "Skipped",
      classes: "bg-surface-2 text-faint ring-[var(--border)]",
    },
    error: {
      Icon: AlertTriangle,
      label: "Error",
      classes: "bg-danger/15 text-danger ring-danger/40",
    },
  };
  const { Icon, label, classes, spin } = config[status];
  return (
    <span
      className={[
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
        "text-[11px] font-semibold uppercase tracking-[0.05em] whitespace-nowrap",
        "ring-1 ring-inset",
        classes,
      ].join(" ")}
    >
      <Icon
        size={12}
        strokeWidth={2.5}
        className={spin ? "motion-safe:animate-spin" : ""}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}

/**
 * Mode chip mirroring the app's live / degraded / mock language. "live" = the
 * Writer LLM synthesized the answer; "degraded" = it was tried but fell back to
 * the deterministic corroboration answer; "mock" = no key (heuristic).
 */
function TeamModeChip({ mode }: { mode: string | undefined }) {
  const config: Record<
    string,
    { Icon: typeof Wifi; label: string; title: string; classes: string }
  > = {
    live: {
      Icon: Wifi,
      label: "Live",
      title: "Synthesized by your connected model from the team's evidence.",
      classes: "bg-verified/15 text-verified ring-verified/40",
    },
    degraded: {
      Icon: AlertTriangle,
      label: "Degraded",
      title:
        "Model call failed — fell back to the deterministic corroboration answer.",
      classes: "bg-danger/15 text-danger ring-danger/40",
    },
    mock: {
      Icon: FlaskConical,
      label: "Heuristic",
      title:
        "No model key — the specialists still ran deterministically and produced a grounded answer.",
      classes: "bg-accent/15 text-accent ring-accent/40",
    },
  };
  const c = config[mode ?? "mock"] ?? config.mock;
  const { Icon, label, title, classes } = c;
  return (
    <span
      title={title}
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        "text-xs font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
        "ring-1 ring-inset",
        classes,
      ].join(" ")}
    >
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** One agent's row in the roster. */
function AgentRow({
  agent,
  loading,
}: {
  agent: Partial<TeamAgent>;
  loading: boolean;
}) {
  const Icon = agentIcon(agent);
  // While the team is still running, any not-yet-resolved agent reads as "working".
  const raw = agent.status;
  const status: RowStatus =
    raw === "done" || raw === "skipped" || raw === "error"
      ? raw
      : loading
        ? "running"
        : "done";
  const ms = typeof agent.ms === "number" && agent.ms >= 0 ? Math.round(agent.ms) : null;
  const name = agent.name || "agent";
  const role = agent.role || "";
  const summary = agent.summary || "";
  const isLlm = agent.kind === "llm";

  return (
    <li className="flex items-start gap-3 rounded-xl border border-app bg-surface/60 p-3">
      <span
        className={[
          "mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ring-1 ring-inset",
          isLlm
            ? "bg-primary/12 text-primary-2 ring-primary/30"
            : "bg-surface-2 text-muted ring-[var(--border)]",
        ].join(" ")}
        aria-hidden="true"
      >
        <Icon size={16} strokeWidth={2.25} />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-display text-sm font-semibold capitalize text-app">
            {name}
          </span>
          <span
            className="rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide text-faint ring-1 ring-inset ring-[var(--border)]"
            title={isLlm ? "Uses your connected model" : "Deterministic — no model call"}
          >
            {isLlm ? "LLM" : "Deterministic"}
          </span>
          <StatusPill status={status} />
          {ms !== null && status !== "running" && (
            <span className="text-[11px] tabular-nums text-faint" title="Time to run">
              {ms} ms
            </span>
          )}
        </div>
        {role && <p className="mt-0.5 text-xs text-muted">{role}</p>}
        {summary && (
          <p className="mt-1 min-w-0 break-words text-xs text-app/90">{summary}</p>
        )}
      </div>
    </li>
  );
}

/**
 * The multi-agent team view. `result` is one orchestration's outcome; `loading`
 * is true while the request is in flight (roster rows then read as "working").
 *
 *   export function AgentTeam({ result, loading }:
 *     { result: AgentTeamResult | null; loading: boolean })
 *
 * Renders nothing meaningful until there's a result or an active load. Never
 * throws — every field is defensively coerced.
 */
export function AgentTeam({
  result,
  loading,
}: {
  result: AgentTeamResult | null;
  loading: boolean;
}) {
  // Nothing to show yet and not loading → render nothing.
  if (!result && !loading) return null;

  const agents: Partial<TeamAgent>[] = Array.isArray(result?.agents)
    ? (result!.agents as Partial<TeamAgent>[])
    : [];
  const answer = typeof result?.answer === "string" ? result!.answer : "";
  const citations = Array.isArray(result?.citations) ? result!.citations : [];
  const count = agents.length;

  return (
    <section
      aria-label="Agent team"
      aria-busy={loading}
      className="flex flex-col gap-3"
    >
      {/* Header: collaborators count + mode */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex items-center gap-2 text-sm font-semibold text-app">
          <Users size={16} strokeWidth={2.25} className="text-primary-2" aria-hidden="true" />
          <span>
            {loading && count === 0
              ? "Assembling the team…"
              : `${count} ${count === 1 ? "agent" : "agents"} collaborated`}
          </span>
        </div>
        {result && <TeamModeChip mode={result.mode} />}
      </div>

      {/* Roster */}
      {count > 0 ? (
        <ul className="flex flex-col gap-2">
          {agents.map((a, i) => (
            <AgentRow key={(a.name ?? "agent") + i} agent={a} loading={loading} />
          ))}
        </ul>
      ) : (
        loading && (
          <ul className="flex flex-col gap-2" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <li
                key={i}
                className="flex items-center gap-3 rounded-xl border border-app bg-surface/40 p-3"
              >
                <span className="h-8 w-8 shrink-0 rounded-lg bg-surface-2 motion-safe:animate-pulse" />
                <span className="h-3 flex-1 rounded bg-surface-2 motion-safe:animate-pulse" />
              </li>
            ))}
          </ul>
        )
      )}

      {/* Synthesized answer */}
      {answer && (
        <div className="rounded-xl border border-app bg-surface p-3.5">
          <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-faint">
            <PenLine size={12} strokeWidth={2.5} aria-hidden="true" />
            <span>Team answer</span>
          </div>
          <div className="prose-tax text-sm text-app">
            {answer.split(/\n{2,}/).map((para, i) => (
              <p key={i}>{para}</p>
            ))}
          </div>

          {/* Citation chips — href-guarded, never render javascript:/data: URLs. */}
          {citations.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5">
              {citations.map((c, i) => {
                const label = c?.title || c?.family || "source";
                const chipClasses = [
                  "inline-flex items-center gap-1 rounded-full px-2.5 py-1",
                  "border border-app bg-app text-[11px] text-app",
                  "transition-colors duration-150",
                ].join(" ");
                return isHttpUrl(c?.url) ? (
                  <a
                    key={i}
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={chipClasses + " hover:border-primary/60 hover:text-primary-2"}
                    title={c?.family ? `${label} · ${c.family}` : label}
                  >
                    <ArrowLeftRight size={10} className="text-primary-2/70" aria-hidden="true" />
                    <span className="max-w-[16rem] truncate">{label}</span>
                  </a>
                ) : (
                  <span
                    key={i}
                    className={chipClasses}
                    title={c?.family ? `${label} · ${c.family}` : label}
                  >
                    <span className="max-w-[16rem] truncate">{label}</span>
                  </span>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Result arrived but empty answer (defensive). */}
      {result && !answer && !loading && (
        <p className="rounded-xl border border-app bg-surface px-3 py-2.5 text-sm text-muted">
          The team ran but didn't produce a written answer. Try rephrasing your goal.
        </p>
      )}
    </section>
  );
}
