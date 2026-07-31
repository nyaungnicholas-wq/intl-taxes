// -----------------------------------------------------------------------------
// TaxLens per-page AI assistant — consumer hooks (contract §3).
//
//   • usePageAssistant(ctx) — each page calls this in render to REGISTER what's
//     currently on screen into the shared AssistantProvider. Stable-stringify of
//     `ctx` drives the effect deps so it only re-registers on a real change.
//   • useAssistant() — read the shared assistant state and drive the dock /
//     inline-explain: { open, setOpen, pageContext, messages, ask, explain,
//     help, mode, loading }.
//
// Both hooks read the single context created in ./AssistantProvider, so the
// dock, launcher, and inline popovers all share one thread + one page context.
// -----------------------------------------------------------------------------

import { useContext, useEffect } from "react";
import type { PageContext } from "../../lib/api";
import { AssistantContext, type AssistantContextValue } from "./AssistantProvider";

/** Internal: read the assistant context or throw a clear developer error. */
function useAssistantContext(): AssistantContextValue {
  const ctx = useContext(AssistantContext);
  if (!ctx) {
    throw new Error(
      "useAssistant()/usePageAssistant() must be used within <AssistantProvider>.",
    );
  }
  return ctx;
}

/**
 * Register the current page's context with the assistant. Call this once in each
 * page component (e.g. `usePageAssistant({ page: "ask", title, summary, data })`).
 *
 * The effect keys on a stable JSON.stringify of `ctx` so it re-registers ONLY
 * when the described page state actually changes — passing a freshly-built object
 * literal every render is fine. On unmount it clears the registration so a page
 * with no assistant context doesn't leave a stale one behind.
 */
export function usePageAssistant(ctx: PageContext): void {
  const { setPageContext } = useAssistantContext();

  // Stable key: same content → same string → effect doesn't re-run. Fall back to
  // the page id if the context somehow isn't serializable.
  let key: string;
  try {
    key = JSON.stringify(ctx);
  } catch {
    key = ctx?.page ?? "";
  }

  useEffect(() => {
    setPageContext(ctx);
    return () => {
      // Clear only if we're still the registered page (best-effort; the provider
      // also guards page-id transitions).
      setPageContext(null);
    };
    // `ctx` is intentionally omitted: `key` is its stable serialization, and
    // `setPageContext` is a stable callback from the provider.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setPageContext]);
}

/**
 * Read the shared assistant state and actions. Use in the CopilotDock,
 * AssistantLauncher, and InlineExplain.
 *
 * The `setPageContext` internal is intentionally not exposed here — pages register
 * via `usePageAssistant`, not by calling the context setter directly.
 */
export function useAssistant(): Omit<AssistantContextValue, "setPageContext"> {
  const {
    open,
    setOpen,
    pageContext,
    messages,
    ask,
    explain,
    help,
    mode,
    loading,
  } = useAssistantContext();

  return {
    open,
    setOpen,
    pageContext,
    messages,
    ask,
    explain,
    help,
    mode,
    loading,
  };
}
