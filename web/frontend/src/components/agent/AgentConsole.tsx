// -----------------------------------------------------------------------------
// TaxLens action agent — approval console (contract §4).
//
// A right-side drawer: the user types a GOAL, we ask the backend to PROPOSE a
// plan (`agentPlan`), and render each step as a card. NOTHING runs on its own —
// the user approves one step at a time, in order (or skips it). Approving a step
// dispatches it to the real engine via `agentAct` and shows the result inline.
//
// Mock-safe: `agentPlan` / `agentAct` degrade server-side to deterministic
// output when there's no LLM key, and every call here is wrapped so an API fault
// NEVER throws — it becomes a friendly inline error. Admin-only tools are
// enforced server-side; the UI additionally disables them (with a tooltip) for
// non-admins and flags them with a shield.
// -----------------------------------------------------------------------------

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Workflow,
  Play,
  ShieldHalf,
  X,
  SkipForward,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  FlaskConical,
  Wifi,
  Users,
  ListChecks,
} from "lucide-react";
import {
  agentPlan,
  agentAct,
  orchestrate,
  type AgentPlan,
  type AgentStep,
  type AgentActResult,
  type AgentTeamResult,
} from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { AgentTeam } from "./AgentTeam";

/** Per-step run state: what the user has done / seen for one plan step. */
type StepState =
  | { kind: "pending" }
  | { kind: "running" }
  | { kind: "done"; result: AgentActResult }
  | { kind: "skipped" };

/** Honour the OS "reduce motion" preference (SSR-safe). */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Compact chip reflecting how the plan was produced (live / degraded / mock). */
function PlanModeChip({ mode }: { mode: string }) {
  const config: Record<
    string,
    { Icon: typeof Wifi; label: string; title: string; classes: string }
  > = {
    live: {
      Icon: Wifi,
      label: "Live",
      title: "Planned by your connected model.",
      classes: "bg-verified/15 text-verified ring-verified/40",
    },
    degraded: {
      Icon: AlertTriangle,
      label: "Degraded",
      title: "Model call failed — fell back to the deterministic keyword planner.",
      classes: "bg-danger/15 text-danger ring-danger/40",
    },
    mock: {
      Icon: FlaskConical,
      label: "Heuristic",
      title: "Deterministic keyword planner (no model key). Steps still run for real.",
      classes: "bg-accent/15 text-chip-accent ring-accent/40",
    },
  };
  const c = config[mode] ?? config.mock;
  const { Icon, label, title, classes } = c;
  return (
    <span
      title={title}
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        "text-xs font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
        "ring-1",
        classes,
      ].join(" ")}
    >
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** A small monospace badge naming the tool a step dispatches to. */
function ToolBadge({ tool }: { tool: string }) {
  return (
    <span className="inline-flex items-center rounded-md bg-surface-2 px-2 py-0.5 font-mono text-[11px] font-medium text-muted ring-1 ring-inset ring-[var(--border)]">
      {tool}
    </span>
  );
}

/** Compact, safe preview of a step's args as key → value rows (never HTML). */
function ArgsPreview({ args }: { args: Record<string, unknown> }) {
  const entries = Object.entries(args ?? {});
  if (entries.length === 0) {
    return (
      <p className="text-xs italic text-faint">No arguments (the tool needs none).</p>
    );
  }
  return (
    <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-1 text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="font-mono text-faint">{k}</dt>
          <dd className="min-w-0 break-words font-mono text-muted">{formatValue(v)}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Render an unknown arg value compactly as a string (objects → compact JSON). */
function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "string") return v || "—";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

/** Compact rendering of a step result: an error banner, or bounded pretty JSON. */
function ResultPreview({ result }: { result: AgentActResult }) {
  if (!result.ok) {
    return (
      <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger ring-1 ring-inset ring-danger/25">
        <AlertTriangle size={14} strokeWidth={2.25} className="mt-0.5 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">{result.error || "This step failed."}</span>
      </div>
    );
  }

  // Pretty, bounded JSON of whatever the engine returned. Bounded so a large
  // response can't blow up the drawer; the user can act again for the full view.
  let text: string;
  try {
    text = JSON.stringify(result.result, null, 2);
  } catch {
    text = String(result.result);
  }
  const MAX = 4000;
  const truncated = text.length > MAX;
  if (truncated) text = text.slice(0, MAX) + "\n… (truncated)";

  return (
    <div className="rounded-lg bg-verified/10 ring-1 ring-inset ring-verified/25">
      <div className="flex items-center gap-2 px-3 pt-2 text-xs font-semibold text-verified">
        <CheckCircle2 size={14} strokeWidth={2.25} aria-hidden="true" />
        <span>Done</span>
      </div>
      <pre className="max-h-56 overflow-auto px-3 pb-3 pt-1 font-mono text-[11px] leading-relaxed text-muted">
        {text}
      </pre>
    </div>
  );
}

interface StepCardProps {
  step: AgentStep;
  index: number;
  active: boolean;
  state: StepState;
  isAdmin: boolean;
  onApprove: () => void;
  onSkip: () => void;
}

/** One proposed step, rendered as an approvable card. */
function StepCard({
  step,
  index,
  active,
  state,
  isAdmin,
  onApprove,
  onSkip,
}: StepCardProps) {
  const requiresAdmin = step.requires_role === "admin";
  const blockedForRole = requiresAdmin && !isAdmin;
  const running = state.kind === "running";
  const done = state.kind === "done";
  const skipped = state.kind === "skipped";
  // The step is actionable only while it's the current one and not yet resolved.
  const actionable = active && !done && !skipped;

  return (
    <li
      className={[
        "rounded-xl border p-3.5 transition-colors",
        active ? "border-primary/50 bg-surface" : "border-app bg-surface/60",
        skipped ? "opacity-60" : "",
      ].join(" ")}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-2 text-[11px] font-semibold text-muted ring-1 ring-inset ring-[var(--border)]">
              {index + 1}
            </span>
            <span className="font-display text-sm font-semibold text-app">{step.label}</span>
            {requiresAdmin && (
              <span
                title="Admin-only tool — enforced on the server."
                className="inline-flex items-center gap-1 rounded-md bg-accent/15 px-1.5 py-0.5 text-[11px] font-semibold text-accent ring-1 ring-inset ring-accent/30"
              >
                <ShieldHalf size={12} strokeWidth={2.5} aria-hidden="true" />
                Admin
              </span>
            )}
            {step.writes && !requiresAdmin && (
              <span className="inline-flex items-center rounded-md bg-warn/15 px-1.5 py-0.5 text-[11px] font-semibold text-warn ring-1 ring-inset ring-warn/30">
                Writes
              </span>
            )}
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span className="text-[11px] uppercase tracking-wide text-faint">Tool</span>
            <ToolBadge tool={step.tool} />
          </div>
        </div>
      </div>

      {/* Args preview */}
      <div className="mt-3 rounded-lg bg-app-2/60 p-2.5">
        <ArgsPreview args={step.args} />
      </div>

      {requiresAdmin && (
        <p className="mt-2 flex items-start gap-1.5 text-[11px] text-muted">
          <ShieldHalf size={12} className="mt-0.5 shrink-0 text-accent" aria-hidden="true" />
          <span>
            {blockedForRole
              ? "Requires the admin role — the server will reject this for your account."
              : "Mutating admin action — you'll run it explicitly below."}
          </span>
        </p>
      )}

      {/* Result / status */}
      {done && (
        <div className="mt-3">
          <ResultPreview result={state.result} />
        </div>
      )}
      {skipped && (
        <p className="mt-3 text-xs italic text-faint">Skipped.</p>
      )}

      {/* Actions — only on the current, unresolved step */}
      {actionable && (
        <div className="mt-3 flex items-center gap-2">
          <button
            type="button"
            onClick={onApprove}
            disabled={running || blockedForRole}
            title={
              blockedForRole
                ? "You need the admin role to run this step."
                : "Run this step now."
            }
            className={[
              "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold",
              "transition-all duration-200",
              blockedForRole
                ? "cursor-not-allowed bg-surface-2 text-faint ring-1 ring-inset ring-[var(--border)]"
                : "bg-primary text-white hover:shadow-[0_0_18px_-6px_rgba(59,107,255,0.7)]",
              running ? "opacity-70" : "",
            ].join(" ")}
          >
            {running ? (
              <Loader2 size={14} className="animate-spin" aria-hidden="true" />
            ) : (
              <Play size={14} strokeWidth={2.5} aria-hidden="true" />
            )}
            {running ? "Running…" : "Approve & run"}
          </button>
          <button
            type="button"
            onClick={onSkip}
            disabled={running}
            className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5 text-xs font-medium text-muted transition-colors hover:text-app disabled:opacity-60"
          >
            <SkipForward size={14} strokeWidth={2.25} aria-hidden="true" />
            Skip
          </button>
        </div>
      )}
    </li>
  );
}

/**
 * The action-agent drawer. `open` shows it; `onClose` dismisses it (backdrop
 * click, the ✕, or Escape). Renders a goal composer → plan → approvable steps.
 * Never throws on an API error — failures become inline messages.
 */
export function AgentConsole({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { user } = useAuth();
  const isAdmin = user?.role === "admin";

  // Two modes share one goal box:
  //   "plan" → the Run-19 propose→approve flow (nothing runs without approval).
  //   "team" → the V3 multi-agent team: one call runs specialists concurrently
  //            server-side and returns a synthesized answer + roster.
  const [mode, setMode] = useState<"plan" | "team">("plan");

  const [goal, setGoal] = useState("");
  const [planning, setPlanning] = useState(false);
  const [plan, setPlan] = useState<AgentPlan | null>(null);
  const [planError, setPlanError] = useState<string | null>(null);
  // Per-step run state, keyed by step id.
  const [stepStates, setStepStates] = useState<Record<string, StepState>>({});
  // Index of the current step awaiting the user's decision.
  const [cursor, setCursor] = useState(0);

  // Agent-team (Auto) mode state.
  const [teamLoading, setTeamLoading] = useState(false);
  const [team, setTeam] = useState<AgentTeamResult | null>(null);
  const [teamError, setTeamError] = useState<string | null>(null);

  const goalRef = useRef<HTMLTextAreaElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  // Remembers the element focused before the drawer opened, to restore on close.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const reduceMotion = useMemo(prefersReducedMotion, []);

  // --- Focus management: move focus in on open + restore on close -----------
  // Mirrors the onboarding tour / copilot dock: remember the opener, focus the
  // goal field, and hand focus back to the opener when the drawer closes.
  useEffect(() => {
    if (!open) return;

    returnFocusRef.current =
      (typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null) ?? null;

    const t = window.setTimeout(() => goalRef.current?.focus(), reduceMotion ? 0 : 60);

    return () => {
      window.clearTimeout(t);
      // Restore focus to the opener on close (guard against detached nodes).
      const el = returnFocusRef.current;
      if (el && typeof el.focus === "function" && document.contains(el)) {
        try {
          el.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [open, reduceMotion]);

  // Escape closes; Tab is trapped within the drawer (role=dialog, aria-modal).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);

  const resetPlan = useCallback(() => {
    setPlan(null);
    setPlanError(null);
    setStepStates({});
    setCursor(0);
  }, []);

  const resetTeam = useCallback(() => {
    setTeam(null);
    setTeamError(null);
  }, []);

  /**
   * Auto — agent team. One call: the backend routes the goal to relevant
   * specialists, runs the deterministic ones concurrently, then a Writer
   * synthesizes a grounded answer. Never throws — any fault becomes an inline
   * message (the endpoint itself degrades to deterministic output with no key).
   */
  const onRunTeam = useCallback(async () => {
    const g = goal.trim();
    if (!g || teamLoading) return;
    setTeamLoading(true);
    setTeamError(null);
    setTeam(null);
    try {
      const r = await orchestrate({ goal: g, page: "agent" });
      setTeam(r);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setTeamError(
        msg || "The team couldn't run just now. Please try again in a moment.",
      );
    } finally {
      setTeamLoading(false);
    }
  }, [goal, teamLoading]);

  const onPlan = useCallback(async () => {
    const g = goal.trim();
    if (!g || planning) return;
    setPlanning(true);
    setPlanError(null);
    setPlan(null);
    setStepStates({});
    setCursor(0);
    try {
      const p = await agentPlan(g);
      setPlan(p);
      // Seed each step as pending.
      const seed: Record<string, StepState> = {};
      for (const s of p.steps) seed[s.id] = { kind: "pending" };
      setStepStates(seed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setPlanError(
        msg || "Couldn't build a plan just now. Please try again in a moment.",
      );
    } finally {
      setPlanning(false);
    }
  }, [goal, planning]);

  const advanceCursor = useCallback(
    (steps: AgentStep[]) => {
      setCursor((c) => Math.min(c + 1, steps.length));
    },
    [],
  );

  const onApprove = useCallback(
    async (step: AgentStep) => {
      if (!plan) return;
      setStepStates((prev) => ({ ...prev, [step.id]: { kind: "running" } }));
      try {
        const res = await agentAct(step.tool, step.args);
        setStepStates((prev) => ({
          ...prev,
          [step.id]: { kind: "done", result: res },
        }));
      } catch (err) {
        // A throw here is a real network/parse fault (the API degrades on a
        // missing key). Present it as a failed result — never crash the drawer.
        const msg = err instanceof Error ? err.message : String(err);
        setStepStates((prev) => ({
          ...prev,
          [step.id]: {
            kind: "done",
            result: {
              tool: step.tool,
              ok: false,
              result: null,
              error: msg || "This step failed to run.",
            },
          },
        }));
      } finally {
        advanceCursor(plan.steps);
      }
    },
    [plan, advanceCursor],
  );

  const onSkip = useCallback(
    (step: AgentStep) => {
      if (!plan) return;
      setStepStates((prev) => ({ ...prev, [step.id]: { kind: "skipped" } }));
      advanceCursor(plan.steps);
    },
    [plan, advanceCursor],
  );

  const allResolved = useMemo(() => {
    if (!plan) return false;
    return plan.steps.every((s) => {
      const st = stepStates[s.id]?.kind;
      return st === "done" || st === "skipped";
    });
  }, [plan, stepStates]);

  if (!open) return null;

  return (
    <div ref={dialogRef} className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Action agent">
      {/* Backdrop */}
      <div
        className="absolute inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onClose}
        aria-hidden="true"
      />

      {/* Panel */}
      <div className="absolute right-0 top-0 flex h-full w-[34rem] max-w-[92%] flex-col border-l border-app bg-app shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-app px-4 py-3">
          <div className="flex items-center gap-2">
            <Workflow size={18} strokeWidth={2.25} className="text-primary-2" aria-hidden="true" />
            <h2 className="font-display text-base font-semibold text-app">Action agent</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="rounded-lg p-1.5 text-muted transition-colors hover:bg-slate-500/10 hover:text-app"
          >
            <X size={18} strokeWidth={2.25} aria-hidden="true" />
          </button>
        </div>

        {/* Mode switch: propose→approve plan  vs  Auto agent team */}
        <div
          role="tablist"
          aria-label="Agent mode"
          className="flex items-center gap-1 border-b border-app px-4 pt-2"
        >
          {(
            [
              { id: "plan", label: "Plan & approve", Icon: ListChecks },
              { id: "team", label: "Auto — agent team", Icon: Users },
            ] as const
          ).map(({ id, label, Icon }) => {
            const selected = mode === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setMode(id)}
                className={[
                  "inline-flex items-center gap-1.5 rounded-t-lg border-b-2 px-3 py-2 text-xs font-semibold",
                  "transition-colors duration-150",
                  selected
                    ? "border-primary text-primary-2"
                    : "border-transparent text-muted hover:text-app",
                ].join(" ")}
              >
                <Icon size={14} strokeWidth={2.25} aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        {/* Scrollable body */}
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
          {/* Goal composer */}
          <div>
            <label
              htmlFor="agent-goal"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-faint"
            >
              What do you want to do?
            </label>
            <textarea
              id="agent-goal"
              ref={goalRef}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  if (mode === "team") void onRunTeam();
                  else void onPlan();
                }
              }}
              rows={3}
              placeholder={
                mode === "team"
                  ? "e.g. Compare US and Ireland corporate tax and explain the US–Ireland treaty."
                  : "e.g. Compare the corporate tax rates for Ireland and Germany, then draft a memo."
              }
              className="w-full resize-y rounded-lg border border-app bg-surface px-3 py-2 text-sm text-app placeholder:text-faint focus:border-primary/60 focus:outline-none"
            />
            <div className="mt-2 flex items-center gap-2">
              {mode === "team" ? (
                <>
                  <button
                    type="button"
                    onClick={() => void onRunTeam()}
                    disabled={teamLoading || goal.trim().length === 0}
                    className={[
                      "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold",
                      "transition-all duration-200",
                      teamLoading || goal.trim().length === 0
                        ? "cursor-not-allowed bg-surface-2 text-faint ring-1 ring-inset ring-[var(--border)]"
                        : "bg-primary text-white hover:shadow-[0_0_20px_-6px_rgba(59,107,255,0.7)]",
                    ].join(" ")}
                  >
                    {teamLoading ? (
                      <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Users size={15} strokeWidth={2.5} aria-hidden="true" />
                    )}
                    {teamLoading ? "Running team…" : "Run agent team"}
                  </button>
                  {(team || teamError) && !teamLoading && (
                    <button
                      type="button"
                      onClick={resetTeam}
                      className="text-xs font-medium text-muted transition-colors hover:text-app"
                    >
                      Clear
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void onPlan()}
                    disabled={planning || goal.trim().length === 0}
                    className={[
                      "inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-semibold",
                      "transition-all duration-200",
                      planning || goal.trim().length === 0
                        ? "cursor-not-allowed bg-surface-2 text-faint ring-1 ring-inset ring-[var(--border)]"
                        : "bg-primary text-white hover:shadow-[0_0_20px_-6px_rgba(59,107,255,0.7)]",
                    ].join(" ")}
                  >
                    {planning ? (
                      <Loader2 size={15} className="animate-spin" aria-hidden="true" />
                    ) : (
                      <Workflow size={15} strokeWidth={2.5} aria-hidden="true" />
                    )}
                    {planning ? "Planning…" : "Plan"}
                  </button>
                  {plan && (
                    <button
                      type="button"
                      onClick={resetPlan}
                      className="text-xs font-medium text-muted transition-colors hover:text-app"
                    >
                      Clear plan
                    </button>
                  )}
                </>
              )}
            </div>
            <p className="mt-1.5 text-[11px] text-faint">
              {mode === "team"
                ? "A team of specialist agents runs concurrently, then synthesizes one grounded, cited answer. Read-only — nothing is written."
                : "Nothing runs until you approve each step. Admin-only steps are enforced on the server."}
            </p>
          </div>

          {/* --- Auto agent-team mode ------------------------------------- */}
          {mode === "team" && (
            <>
              {teamError && (
                <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger ring-1 ring-inset ring-danger/25">
                  <AlertTriangle
                    size={14}
                    strokeWidth={2.25}
                    className="mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <span className="min-w-0 break-words">{teamError}</span>
                </div>
              )}
              {(team || teamLoading) && (
                <AgentTeam result={team} loading={teamLoading} />
              )}
            </>
          )}

          {/* --- Plan & approve mode -------------------------------------- */}
          {mode === "plan" && (
          <>
          {/* Plan error */}
          {planError && (
            <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-xs text-danger ring-1 ring-inset ring-danger/25">
              <AlertTriangle size={14} strokeWidth={2.25} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span className="min-w-0 break-words">{planError}</span>
            </div>
          )}

          {/* Plan summary + mode */}
          {plan && (
            <div className="flex items-start justify-between gap-3 rounded-lg border border-app bg-surface px-3 py-2.5">
              <p className="min-w-0 text-sm text-app">{plan.summary || "Proposed plan."}</p>
              <PlanModeChip mode={plan.mode} />
            </div>
          )}

          {/* Steps */}
          {plan && plan.steps.length > 0 && (
            <ol className="flex flex-col gap-3">
              {plan.steps.map((step, i) => (
                <StepCard
                  key={step.id}
                  step={step}
                  index={i}
                  active={i === cursor}
                  state={stepStates[step.id] ?? { kind: "pending" }}
                  isAdmin={isAdmin}
                  onApprove={() => void onApprove(step)}
                  onSkip={() => onSkip(step)}
                />
              ))}
            </ol>
          )}

          {plan && plan.steps.length === 0 && (
            <p className="rounded-lg border border-app bg-surface px-3 py-2.5 text-sm text-muted">
              No steps were proposed for that goal. Try rephrasing what you want to do.
            </p>
          )}

          {allResolved && plan && plan.steps.length > 0 && (
            <div className="flex items-center gap-2 rounded-lg bg-verified/10 px-3 py-2 text-xs font-semibold text-verified ring-1 ring-inset ring-verified/25">
              <CheckCircle2 size={14} strokeWidth={2.25} aria-hidden="true" />
              All steps handled.
            </div>
          )}
          </>
          )}
        </div>
      </div>
    </div>
  );
}
