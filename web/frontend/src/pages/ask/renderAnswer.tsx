import { Fragment, type ReactNode } from "react";
import SourceChip from "../../components/SourceChip";
import GlossaryText from "../../components/GlossaryText";

// Recognized source families. Only these bracketed tokens become SourceChips —
// this avoids turning incidental brackets (e.g. "[1]", "[note]") into chips.
const KNOWN_FAMILIES = new Set([
  "pwc",
  "ey",
  "oecd",
  "imf",
  "world bank",
  "worldbank",
  "deloitte",
]);

// Matches inline tags like "[PwC]", "[OECD]", "[World Bank]".
const TAG_RE = /\[([A-Za-z][A-Za-z .&-]{0,24})\]/g;

function isFamily(token: string): boolean {
  return KNOWN_FAMILIES.has(token.trim().toLowerCase());
}

export interface RenderAnswerOptions {
  /**
   * When true, plain-text segments are wrapped in <GlossaryText> so recognized
   * tax terms get hover-to-define marks. A single shared dedupe set is used
   * across the whole answer so each term lights up only once.
   */
  glossary?: boolean;
  /** When false, suppresses the editorial drop-cap (used by the Explain panel). */
  dropCap?: boolean;
}

/** Wrap a plain-text run, optionally with glossary hovercards. */
function textRun(
  text: string,
  key: string,
  glossary: boolean,
  used: Set<string> | undefined,
): ReactNode {
  if (glossary && used) {
    return (
      <GlossaryText key={key} used={used}>
        {text}
      </GlossaryText>
    );
  }
  return <Fragment key={key}>{text}</Fragment>;
}

/**
 * Render a single line of the prose answer, replacing inline `[Family]` tags
 * with small inline SourceChips. Unknown bracketed tokens are left as plain text.
 */
function renderLine(
  line: string,
  lineKey: string,
  glossary: boolean,
  used: Set<string> | undefined,
): ReactNode {
  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let partIdx = 0;

  TAG_RE.lastIndex = 0;
  while ((match = TAG_RE.exec(line)) !== null) {
    const [full, inner] = match;
    if (!isFamily(inner)) continue; // leave non-family brackets untouched

    if (match.index > lastIndex) {
      nodes.push(
        textRun(line.slice(lastIndex, match.index), `${lineKey}-t${partIdx++}`, glossary, used),
      );
    }
    nodes.push(
      <SourceChip
        key={`${lineKey}-c${partIdx++}`}
        family={inner.trim()}
        className="mx-0.5 -translate-y-px align-middle"
      />,
    );
    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    nodes.push(textRun(line.slice(lastIndex), `${lineKey}-t${partIdx++}`, glossary, used));
  }

  return nodes.length ? nodes : line;
}

/**
 * Render the full prose answer: newlines preserved as separate lines, and any
 * inline `[Family]` tags swapped for SourceChips. The first non-empty line gets
 * an editorial drop-cap for the "verdict" treatment (Bold v2).
 *
 * Pass `{ glossary: true }` to wrap recognized tax terms with hover-to-define
 * marks (used in the answer prose and the Explain panel). `{ dropCap: false }`
 * disables the opening drop-cap.
 */
export function renderAnswer(answer: string, options: RenderAnswerOptions = {}): ReactNode {
  const { glossary = false, dropCap = true } = options;
  // One shared dedupe set per answer so a term is wrapped only once across all
  // lines, not once per line.
  const used = glossary ? new Set<string>() : undefined;

  const lines = answer.replace(/\r\n/g, "\n").split("\n");
  // Index of the first non-empty line — gets the drop-cap.
  const firstTextIdx = lines.findIndex((l) => l.trim() !== "");

  return lines.map((line, i) => {
    if (line.trim() === "") {
      // Preserve paragraph spacing for blank lines.
      return <div key={`blank-${i}`} className="h-3" aria-hidden="true" />;
    }
    return (
      <p
        key={`line-${i}`}
        className={[
          "leading-relaxed",
          // Drop-cap on the opening line: large serif initial that floats left.
          dropCap && i === firstTextIdx
            ? "first-letter:float-left first-letter:mr-2.5 first-letter:mt-1 first-letter:font-display first-letter:text-5xl first-letter:font-semibold first-letter:leading-[0.82] first-letter:text-primary-2 sm:first-letter:text-6xl"
            : "",
        ].join(" ")}
      >
        {renderLine(line, `line-${i}`, glossary, used)}
      </p>
    );
  });
}
