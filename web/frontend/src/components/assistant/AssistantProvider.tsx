// -----------------------------------------------------------------------------
// TaxLens per-page AI assistant — shared state provider (contract §3).
//
// Holds, in one React context, everything the docked Copilot / inline explain /
// floating launcher share:
//   • the current PageContext (what the visible page is showing),
//   • the dock open/closed state,
//   • the message thread,
//   • the current page-help card,
//   • the last AI `mode` and a `loading` flag.
//
// Every AI call is routed through `api.assistantExplain`, which itself degrades
// to a deterministic "mock"/"degraded" answer when there is no LLM key — so this
// provider NEVER throws on an API failure. A network/parse error is caught and
// surfaced as a friendly assistant message instead.
//
// Consumers use the hooks in ./useAssistant (usePageAssistant to register a
// page, useAssistant to read state + drive ask/explain).
// -----------------------------------------------------------------------------

import {
  createContext,
  useCallback,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  assistantExplain,
  assistantHelp,
  type AssistantHelp,
  type PageContext,
  type ReadingLevel,
} from "../../lib/api";
import { useReading } from "../../lib/reading";

/** One turn in the assistant thread. `mode` marks how the answer was produced. */
export interface AssistantMessage {
  role: "user" | "assistant";
  content: string;
  mode?: string;
}

/**
 * The direct result of a single `explain` call. Returned per-request so each
 * inline popover gets ITS OWN answer back — no scanning the shared thread and
 * hoping to pick the right turn. `id` is the unique request id assigned to this
 * call; `answer`/`mode` are that request's own result (or a friendly error).
 */
export interface ExplainResult {
  id: number;
  answer: string;
  mode: string | null;
}

/** The full assistant context surface shared across the dock / launcher / inline. */
export interface AssistantContextValue {
  open: boolean;
  setOpen: (b: boolean) => void;
  /** The page currently registered via usePageAssistant (null before any page registers). */
  pageContext: PageContext | null;
  /** Internal: pages call this (through usePageAssistant) to register themselves. */
  setPageContext: (ctx: PageContext | null) => void;
  messages: AssistantMessage[];
  /** Send a free-text question about the current page. */
  ask: (text: string) => Promise<void>;
  /**
   * Explain a clicked term / figure (used by InlineExplain). Resolves to THIS
   * call's own result, keyed by a unique request id — so concurrent popovers
   * never adopt each other's answers. Also appended to the shared thread.
   */
  explain: (selection: string) => Promise<ExplainResult>;
  /** The static page-help card for the current page (drives the dock's default state). */
  help: AssistantHelp | null;
  /** The mode of the last AI answer: "live" | "degraded" | "mock" | null. */
  mode: string | null;
  loading: boolean;
}

export const AssistantContext = createContext<AssistantContextValue | null>(null);

// A friendly, non-technical failure line. The API layer already degrades to a
// deterministic answer when there's no key, so reaching this means an actual
// network/parse fault — we still never throw.
const FRIENDLY_ERROR =
  "Sorry — I couldn't reach the assistant just now. Please try again in a moment.";

/** Cap the on-screen context we send with each call (contract §3: ~4000 chars). */
const CONTEXT_CAP = 4000;

/**
 * Build the short "what's on screen" context string sent to the backend, from
 * the registered PageContext. Summary + a compact JSON of `data`, capped.
 */
function buildContext(ctx: PageContext | null): string {
  if (!ctx) return "";
  const parts: string[] = [];
  if (ctx.title) parts.push(ctx.title);
  if (ctx.summary) parts.push(ctx.summary);
  if (ctx.data && Object.keys(ctx.data).length > 0) {
    try {
      parts.push(JSON.stringify(ctx.data));
    } catch {
      /* non-serializable data → skip it rather than throw */
    }
  }
  const joined = parts.join("\n");
  return joined.length > CONTEXT_CAP ? joined.slice(0, CONTEXT_CAP) : joined;
}

/**
 * Read the reading level defensively. `useReading` throws if it's used outside a
 * <ReadingProvider>; the assistant must still work if the provider tree is
 * partial, so we swallow that and default to "pro".
 */
function useReadingLevelSafe(): ReadingLevel {
  try {
    return useReading().level;
  } catch {
    return "pro";
  }
}

/**
 * Root provider for the per-page assistant. Mounted once at the app root by the
 * App integrator, INSIDE <ReadingProvider>. Resilient: any API error becomes a
 * friendly assistant message; nothing here throws.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pageContext, setPageContextState] = useState<PageContext | null>(null);
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [help, setHelp] = useState<AssistantHelp | null>(null);
  const [mode, setMode] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const level = useReadingLevelSafe();

  // Always read the freshest page context / level inside async callbacks without
  // re-creating those callbacks on every registration (keeps identities stable).
  const pageRef = useRef<PageContext | null>(pageContext);
  pageRef.current = pageContext;
  const levelRef = useRef<ReadingLevel>(level);
  levelRef.current = level;

  // Track the page id whose help we've loaded, so registering the same page
  // repeatedly doesn't re-fetch, and a page CHANGE swaps the help card.
  const helpPageRef = useRef<string | null>(null);

  // Monotonic request-id source. Every ask/explain call takes the next id so
  // its result can be returned keyed to exactly that call — this is what stops
  // two concurrent inline popovers from adopting each other's answers.
  const reqIdRef = useRef<number>(0);

  /**
   * Register the current page. Called by usePageAssistant. On a page-id change,
   * (re)load the static help card — this works with zero LLM. Failures leave a
   * null help card (the dock still renders).
   */
  const setPageContext = useCallback((ctx: PageContext | null) => {
    setPageContextState(ctx);

    const nextPage = ctx?.page ?? null;
    if (nextPage === helpPageRef.current) return; // same page → keep help
    helpPageRef.current = nextPage;

    if (!nextPage) {
      setHelp(null);
      return;
    }
    void assistantHelp(nextPage)
      .then((h) => {
        // Guard against a race: only apply if we're still on this page.
        if (helpPageRef.current === nextPage) setHelp(h);
      })
      .catch(() => {
        if (helpPageRef.current === nextPage) setHelp(null);
      });
  }, []);

  /**
   * Shared core for both `ask` (free-text question) and `explain` (clicked
   * selection). Assigns a UNIQUE request id, appends the user turn, calls the
   * API, appends the answer, records the mode, and RETURNS this call's own
   * result keyed by that id. Never throws — API faults become a friendly
   * message (returned as this request's answer too).
   */
  const run = useCallback(
    async (opts: {
      question?: string;
      selection?: string;
    }): Promise<ExplainResult> => {
      const id = ++reqIdRef.current;
      const page = pageRef.current;
      const userText = (opts.question ?? opts.selection ?? "").trim();
      if (!userText) return { id, answer: "", mode: null };

      setMessages((prev) => [...prev, { role: "user", content: userText }]);
      setLoading(true);
      try {
        const res = await assistantExplain({
          page: page?.page ?? "unknown",
          question: opts.question,
          selection: opts.selection,
          context: buildContext(page),
          level: levelRef.current,
        });
        setMode(res.mode);
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: res.answer, mode: res.mode },
        ]);
        // Return THIS request's own answer — the caller keys on `id`, so
        // whichever call resolves first can't be mistaken for another's.
        return { id, answer: res.answer, mode: res.mode };
      } catch {
        // The API layer degrades on a missing key; a throw here is a real
        // network/parse fault. Surface it gently and keep the app alive.
        setMode(null);
        setMessages((prev) => [
          ...prev,
          { role: "assistant", content: FRIENDLY_ERROR },
        ]);
        return { id, answer: FRIENDLY_ERROR, mode: null };
      } finally {
        setLoading(false);
      }
    },
    [],
  );

  // `ask` (dock chat) only cares that the turn landed in the shared thread, so
  // it discards the per-request result and keeps its Promise<void> contract.
  const ask = useCallback(
    async (text: string): Promise<void> => {
      await run({ question: text });
    },
    [run],
  );
  // `explain` (inline popovers) returns the per-request result so each popover
  // renders ONLY its own answer.
  const explain = useCallback(
    (selection: string): Promise<ExplainResult> => run({ selection }),
    [run],
  );

  const value = useMemo<AssistantContextValue>(
    () => ({
      open,
      setOpen,
      pageContext,
      setPageContext,
      messages,
      ask,
      explain,
      help,
      mode,
      loading,
    }),
    [open, pageContext, setPageContext, messages, ask, explain, help, mode, loading],
  );

  return (
    <AssistantContext.Provider value={value}>
      {children}
    </AssistantContext.Provider>
  );
}
