// -----------------------------------------------------------------------------
// TaxLens per-page AI assistant — inline explain-on-click (contract §3).
//
//   <InlineExplain term="Permanent establishment">PE</InlineExplain>
//
// Wraps a word/phrase with a dotted-underline, keyboard-activatable trigger. On
// click (or Enter/Space) it opens a small token-styled popover anchored beneath
// the word and calls `useAssistant().explain(term)`, showing loading → answer.
//
// Design notes:
//   • The trigger mirrors the existing GlossaryText hovercard mark: a dotted
//     `text-app` underline with `cursor-help`, focus ring, and Enter/Space/Esc
//     handling — so the two inline affordances read as one family.
//   • `useAssistant().explain` returns THIS call's own answer, keyed by a unique
//     request id assigned in the provider. The popover awaits that promise and
//     renders only the answer it got back — so two popovers opened back-to-back
//     (term A then term B before A resolves) never adopt each other's result.
//     The answer still lands in the shared dock thread; the popover just no
//     longer has to guess which thread turn was "its" one.
//   • Fully self-contained & idempotent: safe to render many times on a page.
//     Each instance owns its own open/loading/answer state; the shared thread is
//     only appended to (via the single explain() call), never read here.
//   • Never throws. The provider's `explain` already swallows API faults into a
//     friendly assistant message; on the off chance nothing lands we show
//     "Couldn't load explanation." The popover closes on outside-click / Esc and
//     is absolutely positioned so it never shifts page layout.
// -----------------------------------------------------------------------------

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { useAssistant } from "./useAssistant";

/** Fallback shown if the explain call resolves without any assistant answer. */
const NO_ANSWER = "Couldn't load explanation.";

export interface InlineExplainProps {
  /** The term/phrase to explain — sent verbatim to `useAssistant().explain`. */
  term: string;
  /** Visible label; defaults to the term itself when omitted. */
  children?: ReactNode;
}

/**
 * Inline, click-to-explain wrapper. Renders `children` (or `term`) as a small
 * dotted-underline button; clicking opens a popover with a grounded explanation
 * from the shared assistant. Keyboard-accessible and non-blocking.
 */
export function InlineExplain({ term, children }: InlineExplainProps) {
  const { explain } = useAssistant();

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState<string | null>(null);
  // Whether this popover has fired an explain() at least once (so re-opening the
  // same term shows the cached answer instead of re-fetching).
  const [fetched, setFetched] = useState(false);

  const popId = useId();
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  // Local sequence for this popover's own fetches. Guards against a stale async
  // resolution applying after the popover re-fired (e.g. reopen → refetch): only
  // the latest local fetch is allowed to write state.
  const localSeqRef = useRef<number>(0);

  const label = children ?? term;

  const close = useCallback(() => {
    setOpen(false);
    // Return focus to the trigger for keyboard users after an Esc / outside close.
    triggerRef.current?.focus();
  }, []);

  /**
   * Fire the explain call for this term. Awaits explain (which never throws —
   * the provider degrades faults to a friendly message) and adopts the answer
   * it returns for THIS request. Because the provider keys every call by a
   * unique request id and hands back that call's own result, a sibling popover
   * resolving first can never overwrite this one's answer.
   */
  const fetchExplanation = useCallback(async () => {
    const seq = ++localSeqRef.current;
    setLoading(true);
    setAnswer(null);
    setFetched(true);
    try {
      const result = await explain(term);
      // Ignore if this popover re-fired in the meantime.
      if (localSeqRef.current !== seq) return;
      const text = result.answer && result.answer.trim() ? result.answer : NO_ANSWER;
      setAnswer(text);
    } catch {
      // Defensive only: `explain` is designed never to throw.
      if (localSeqRef.current === seq) setAnswer(NO_ANSWER);
    } finally {
      if (localSeqRef.current === seq) setLoading(false);
    }
  }, [explain, term]);

  const onTriggerActivate = useCallback(() => {
    if (open) {
      close();
      return;
    }
    setOpen(true);
    if (!fetched) void fetchExplanation();
  }, [open, close, fetched, fetchExplanation]);

  const onTriggerKeyDown = useCallback(
    (e: ReactKeyboardEvent<HTMLButtonElement>) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        onTriggerActivate();
      } else if (e.key === "Escape" && open) {
        e.preventDefault();
        close();
      }
    },
    [onTriggerActivate, open, close],
  );

  // Close on outside pointer-down and on Escape while open. Listeners are only
  // attached while open, and torn down on close/unmount — so rendering many
  // InlineExplain instances doesn't accumulate global handlers.
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (e: MouseEvent) => {
      const node = wrapRef.current;
      if (node && e.target instanceof Node && !node.contains(e.target)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        close();
      }
    };

    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, close]);

  return (
    <span ref={wrapRef} className="relative inline-block">
      <button
        ref={triggerRef}
        type="button"
        aria-label={`Explain ${term}`}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        onClick={onTriggerActivate}
        onKeyDown={onTriggerKeyDown}
        className="cursor-help rounded-sm bg-transparent p-0 font-medium text-app underline decoration-dotted decoration-primary-2/70 decoration-from-font underline-offset-[3px] transition-colors duration-150 hover:decoration-primary-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
      >
        {label}
      </button>

      {open && (
        <span
          role="dialog"
          id={popId}
          aria-label={`Explain ${term}`}
          className="animate-fade absolute left-1/2 top-full z-40 mt-2 block w-[min(20rem,80vw)] max-w-[320px] -translate-x-1/2 rounded-xl border border-app bg-surface p-3.5 text-left shadow-[0_18px_50px_-18px_rgba(0,0,0,0.55)] ring-1 ring-black/5 dark:ring-white/5"
        >
          {/* little caret */}
          <span
            aria-hidden="true"
            className="absolute -top-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 border-l border-t border-app bg-surface"
          />

          <span className="block font-display text-sm font-semibold leading-snug text-app">
            {term}
          </span>

          <span className="mt-1.5 block text-[0.8rem] leading-relaxed text-muted">
            {loading ? (
              <span className="inline-flex items-center gap-1.5 text-faint">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 animate-pulse rounded-full bg-primary-2"
                />
                Explaining…
              </span>
            ) : (
              <span className="prose-tax text-[0.8rem] leading-relaxed text-muted">
                {answer ?? NO_ANSWER}
              </span>
            )}
          </span>
        </span>
      )}
    </span>
  );
}

export default InlineExplain;
