import { Wifi, FlaskConical, AlertTriangle } from "lucide-react";

interface ModePillProps {
  /** "live" = a probe succeeded; "degraded" = key present but failing (e.g. 429);
   *  "mock" = no key configured; null while loading. */
  mode: "live" | "degraded" | "mock" | null;
  className?: string;
}

/**
 * Bold-v2 mode pill reflecting the REAL backend LLM state from /api/health.
 * "live" = real model; "degraded" = configured but failing (serving deterministic
 * fallbacks); "mock" = deterministic demo data (no key).
 */
export default function ModePill({ mode, className = "" }: ModePillProps) {
  if (mode === null) {
    return (
      <span
        className={[
          "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
          "text-xs font-semibold uppercase tracking-[0.06em]",
          "bg-slate-500/15 text-muted ring-1 ring-slate-500/25",
          className,
        ].join(" ")}
      >
        <span className="h-2 w-2 animate-pulse rounded-full bg-slate-400" aria-hidden="true" />
        <span>checking…</span>
      </span>
    );
  }

  const config = {
    live: {
      Icon: Wifi,
      label: "Live",
      title: "Live mode — connected to model",
      classes:
        "bg-verified/15 text-verified ring-verified/40 dark:shadow-[0_0_16px_-6px_rgba(34,197,94,0.55)]",
    },
    degraded: {
      Icon: AlertTriangle,
      label: "Degraded",
      title: "LLM down — key configured but the model call is failing (e.g. quota). Serving deterministic fallbacks.",
      classes: "bg-danger/15 text-danger ring-danger/40",
    },
    mock: {
      Icon: FlaskConical,
      label: "Demo",
      title: "Demo mode — add a Gemini key for live answers",
      classes: "bg-accent/15 text-chip-accent ring-accent/40",
    },
  }[mode];

  const { Icon, label, title, classes } = config;
  return (
    <span
      title={title}
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        "text-xs font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
        "ring-1 transition-colors duration-200",
        classes,
        className,
      ].join(" ")}
    >
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
