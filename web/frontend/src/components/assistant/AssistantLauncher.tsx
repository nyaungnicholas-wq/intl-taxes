// -----------------------------------------------------------------------------
// TaxLens per-page AI assistant — floating launcher (contract §3).
//
// A round button pinned bottom-right that opens the docked Copilot. It is hidden
// while the dock is open (the dock has its own close button), so the two never
// overlap. Sits above page content but below true modals. Rendered globally by
// the App integrator, so it appears on every tab.
// -----------------------------------------------------------------------------

import { Sparkles } from "lucide-react";
import { useAssistant } from "./useAssistant";

/**
 * Floating bottom-right entry point for the assistant. Reads open state from
 * `useAssistant()`; renders nothing while the dock is open.
 */
export function AssistantLauncher() {
  const { open, setOpen } = useAssistant();

  // Hidden while the dock is open — the dock owns dismissal from there.
  if (open) return null;

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      aria-label="Open assistant"
      title="Assistant"
      className={[
        "fixed bottom-5 right-5 z-30 inline-flex h-14 w-14 items-center justify-center rounded-full",
        "border border-app bg-surface text-primary-2",
        "shadow-[0_10px_30px_-8px_rgba(0,0,0,0.5)]",
        "cursor-pointer transition-all duration-200 motion-reduce:transition-none",
        "hover:-translate-y-0.5 hover:border-primary/60 hover:text-app",
        "hover:shadow-[0_14px_36px_-8px_rgba(59,107,255,0.55)]",
      ].join(" ")}
    >
      <Sparkles size={22} aria-hidden="true" />
    </button>
  );
}
