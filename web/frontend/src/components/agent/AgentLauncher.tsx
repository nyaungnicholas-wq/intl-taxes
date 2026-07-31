// -----------------------------------------------------------------------------
// TaxLens action-agent launcher (contract §4).
//
// A compact header button ("Agent") that owns its own open state and renders the
// <AgentConsole> drawer. The App integrator drops this into the header next to
// ThemeToggle / ReadingLevelToggle. Shape + token classes mirror ThemeToggle so
// it sits cleanly in the header row.
// -----------------------------------------------------------------------------

import { useState } from "react";
import { Workflow } from "lucide-react";
import { AgentConsole } from "./AgentConsole";

/**
 * Header entry point for the action agent. Toggles a self-owned drawer; no props.
 */
export function AgentLauncher({ className = "" }: { className?: string }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label="Open the action agent"
        title="Action agent — plan and run steps with your approval"
        className={[
          "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5",
          "border border-app bg-surface text-app text-xs font-medium",
          "cursor-pointer transition-all duration-200",
          "hover:border-primary/60 hover:text-primary-2 hover:shadow-[0_0_18px_-6px_rgba(59,107,255,0.6)]",
          className,
        ].join(" ")}
      >
        <Workflow size={16} strokeWidth={2.25} aria-hidden="true" />
        <span>Agent</span>
      </button>

      <AgentConsole open={open} onClose={() => setOpen(false)} />
    </>
  );
}
