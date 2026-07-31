import {
  Fragment,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useGlossary } from "./useGlossary";
import type { GlossaryTerm } from "../lib/api";

// ---------------------------------------------------------------------------
// Matching model
// ---------------------------------------------------------------------------

interface AliasEntry {
  alias: string; // the literal string to look for
  lower: string; // lower-cased alias for case-insensitive compare
  acronym: boolean; // true → must match exact-case (e.g. CIT, WHT, PE, DTA)
  term: GlossaryTerm; // the glossary entry this alias resolves to
}

// A token is either plain text or a recognized glossary term to wrap.
type Token =
  | { kind: "text"; text: string }
  | { kind: "term"; text: string; term: GlossaryTerm };

const WORD_CHAR = /[A-Za-z0-9]/;

// An acronym alias is short and all-caps (CIT, WHT, PE, VAT, DTA, CFC, GAAR…).
// These must match exact-case so "pe" inside "people" or "type" never lights up.
function isAcronym(alias: string): boolean {
  return /^[A-Z][A-Z0-9]{1,6}$/.test(alias);
}

/**
 * Flatten the glossary into a single alias list, longest-first. Longest-first
 * ordering means a multi-word alias ("permanent establishment") is preferred
 * over a shorter overlapping one at the same position.
 */
function buildAliasIndex(terms: GlossaryTerm[]): AliasEntry[] {
  const entries: AliasEntry[] = [];
  const seen = new Set<string>(); // de-dupe identical alias strings (keep first)
  for (const term of terms) {
    const aliases = term.aliases && term.aliases.length ? term.aliases : [term.term];
    for (const alias of aliases) {
      const a = alias.trim();
      if (!a) continue;
      const key = a.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      entries.push({
        alias: a,
        lower: key,
        acronym: isAcronym(a),
        term,
      });
    }
  }
  // Longest alias first; stable enough for our purposes.
  entries.sort((x, y) => y.alias.length - x.alias.length);
  return entries;
}

/** Whole-word check: the chars flanking [start,end) must not be word chars. */
function isWordBoundary(text: string, start: number, end: number): boolean {
  const before = start > 0 ? text[start - 1] : "";
  const after = end < text.length ? text[end] : "";
  return !WORD_CHAR.test(before) && !WORD_CHAR.test(after);
}

/**
 * Tokenize a string into plain-text and term tokens. Only the FIRST occurrence
 * of each distinct term is wrapped (tracked in `used`), so the prose isn't
 * peppered with repeated hovercards. `used` is shared across calls within one
 * GlossaryText so multi-line answers don't re-wrap the same term per line.
 */
function tokenize(
  text: string,
  index: AliasEntry[],
  used: Set<string>,
): Token[] {
  const tokens: Token[] = [];
  let buffer = "";
  let i = 0;

  const flush = () => {
    if (buffer) {
      tokens.push({ kind: "text", text: buffer });
      buffer = "";
    }
  };

  while (i < text.length) {
    let matched: AliasEntry | null = null;
    let matchLen = 0;

    // Try aliases longest-first; take the first that fits at this position.
    for (const entry of index) {
      if (used.has(entry.term.term)) continue; // already wrapped this term once
      const len = entry.alias.length;
      if (i + len > text.length) continue;
      const slice = text.slice(i, i + len);
      const ok = entry.acronym
        ? slice === entry.alias // exact-case for acronyms
        : slice.toLowerCase() === entry.lower; // case-insensitive otherwise
      if (!ok) continue;
      if (!isWordBoundary(text, i, i + len)) continue;
      matched = entry;
      matchLen = len;
      break;
    }

    if (matched) {
      flush();
      used.add(matched.term.term);
      tokens.push({ kind: "term", text: text.slice(i, i + matchLen), term: matched.term });
      i += matchLen;
    } else {
      buffer += text[i];
      i += 1;
    }
  }
  flush();
  return tokens;
}

// ---------------------------------------------------------------------------
// Hovercard term
// ---------------------------------------------------------------------------

function GlossaryMark({ text, term }: { text: string; term: GlossaryTerm }) {
  const [open, setOpen] = useState(false);
  const tipId = useId();
  const closeTimer = useRef<number | null>(null);

  const clearTimer = () => {
    if (closeTimer.current !== null) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = null;
    }
  };
  const show = () => {
    clearTimer();
    setOpen(true);
  };
  // Small delay on leave so moving cursor toward the card doesn't dismiss it.
  const scheduleHide = () => {
    clearTimer();
    closeTimer.current = window.setTimeout(() => setOpen(false), 90);
  };

  return (
    <span
      className="relative inline-block"
      onMouseEnter={show}
      onMouseLeave={scheduleHide}
    >
      <span
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onFocus={show}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            setOpen(false);
            (e.currentTarget as HTMLElement).blur();
          } else if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        className="cursor-help rounded-sm font-medium text-app underline decoration-dotted decoration-primary-2/70 decoration-from-font underline-offset-[3px] transition-colors duration-150 hover:decoration-primary-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
      >
        {text}
      </span>

      {open && (
        <span
          role="tooltip"
          id={tipId}
          className="animate-fade absolute left-1/2 top-full z-30 mt-2 w-72 max-w-[min(18rem,80vw)] -translate-x-1/2 rounded-xl border border-app bg-surface p-3.5 text-left shadow-[0_18px_50px_-18px_rgba(0,0,0,0.55)] ring-1 ring-black/5 dark:ring-white/5"
        >
          {/* little caret */}
          <span
            aria-hidden="true"
            className="absolute -top-1.5 left-1/2 h-3 w-3 -translate-x-1/2 rotate-45 border-l border-t border-app bg-surface"
          />
          <span className="block font-display text-sm font-semibold leading-snug text-app">
            {term.term}
          </span>
          <span className="mt-1.5 block text-[0.8rem] leading-relaxed text-muted">
            {term.definition}
          </span>
        </span>
      )}
    </span>
  );
}

// ---------------------------------------------------------------------------
// Public component
// ---------------------------------------------------------------------------

export interface GlossaryTextProps {
  /** Plain text to scan for glossary terms. */
  children: string;
  /**
   * Optional shared dedupe set. Pass the SAME set across sibling GlossaryText
   * instances (e.g. each line of a multi-line answer) so a term is wrapped only
   * once across the whole block, not once per line.
   */
  used?: Set<string>;
  className?: string;
}

/**
 * Wrap recognized tax terms in a string with hover-to-define marks. Whole-word
 * matches only; acronyms (CIT/WHT/PE…) match exact-case, other aliases match
 * case-insensitively; the longest alias wins; only the first occurrence of each
 * term is wrapped. While the glossary loads (or if it fails) the text renders
 * plain.
 */
export default function GlossaryText({ children, used, className }: GlossaryTextProps) {
  const { terms } = useGlossary();
  const index = useMemo(() => buildAliasIndex(terms), [terms]);

  // A local set is created once per render-pass when no shared set is supplied.
  const localUsed = useRef<Set<string>>(new Set());

  const nodes = useMemo<ReactNode>(() => {
    if (!children) return children;
    if (index.length === 0) return children; // not loaded / empty → plain text
    const dedupe = used ?? (localUsed.current = new Set());
    const tokens = tokenize(children, index, dedupe);
    if (tokens.length === 1 && tokens[0].kind === "text") return children;
    return tokens.map((tok, i) =>
      tok.kind === "term" ? (
        <GlossaryMark key={`g-${i}`} text={tok.text} term={tok.term} />
      ) : (
        <Fragment key={`t-${i}`}>{tok.text}</Fragment>
      ),
    );
    // `used` is an external set; including it would not change the memo output
    // meaningfully, but we key on identity to stay correct if it swaps.
  }, [children, index, used]);

  if (className) return <span className={className}>{nodes}</span>;
  return <>{nodes}</>;
}
