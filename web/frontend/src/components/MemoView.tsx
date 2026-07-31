import {
  FileText,
  Landmark,
  Scale,
  AlertTriangle,
  ShieldAlert,
  GitBranch,
  CheckCircle2,
  BookMarked,
  type LucideIcon,
} from "lucide-react";
import type { Memo, MemoSection, MemoSectionKind } from "../lib/api";
import SourceChip from "./SourceChip";
import ConfidenceChip from "./ConfidenceChip";
import { renderAnswer } from "../pages/ask/renderAnswer";

// Per-kind lucide icon — picks up the editorial intent of each section.
const KIND_ICON: Record<MemoSectionKind, LucideIcon> = {
  facts: FileText,
  applicable_law: Landmark,
  treaty_analysis: Scale,
  exceptions: AlertTriangle,
  risks: ShieldAlert,
  alternatives: GitBranch,
  recommendation: CheckCircle2,
  sources: BookMarked,
};

// Tone treatment per kind. `recommendation` gets accent emphasis (verdict-like);
// `risks` / `exceptions` get a caution tone echoing the QC "Needs review" banner.
type Tone = "recommendation" | "caution" | "neutral";

function toneFor(kind: MemoSectionKind): Tone {
  if (kind === "recommendation") return "recommendation";
  if (kind === "risks" || kind === "exceptions") return "caution";
  return "neutral";
}

const TONE_SHELL: Record<Tone, string> = {
  recommendation: "rounded-xl border border-accent/40 bg-accent/[0.06] p-5 sm:p-6",
  caution: "rounded-xl border border-warn/45 bg-warn/[0.07] ring-1 ring-warn/20 p-5 sm:p-6",
  neutral: "rounded-xl border border-app bg-surface shadow-sm p-5 sm:p-6",
};

const TONE_ICON_SHELL: Record<Tone, string> = {
  recommendation: "border-accent/30 bg-surface text-accent",
  caution: "border-warn/40 bg-surface text-warn",
  neutral: "border-app bg-surface-2 text-primary-2",
};

function MemoSectionBlock({ section }: { section: MemoSection }) {
  const Icon = KIND_ICON[section.kind] ?? FileText;
  const tone = toneFor(section.kind);

  return (
    <section aria-label={section.heading} className={TONE_SHELL[tone]}>
      <header className="flex items-center gap-3">
        <span
          className={[
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border shadow-sm",
            TONE_ICON_SHELL[tone],
          ].join(" ")}
        >
          <Icon size={18} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <h3 className="font-display text-lg font-semibold leading-tight tracking-tight text-app">
          {section.heading}
        </h3>
        <div className="ml-auto shrink-0">
          <ConfidenceChip confidence={section.confidence} />
        </div>
      </header>

      {/* Body rendered through the SHARED renderAnswer helper so inline [Family]
          chips + glossary hovercards behave exactly like the flat answer. */}
      <div className="mt-4 space-y-1.5 text-[1.04rem] leading-relaxed text-app">
        {renderAnswer(section.body, { glossary: true, dropCap: false })}
      </div>

      {section.source_families.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-1.5">
          {section.source_families.map((fam) => (
            <SourceChip key={fam} family={fam} />
          ))}
        </div>
      )}
    </section>
  );
}

/**
 * Renders a Professional-Reasoning Memo: a cited bottom-line summary (verdict
 * treatment) followed by the editorial sections in order. Reuses renderAnswer /
 * SourceChip / ConfidenceChip — no new design system.
 *
 * NOTE: the memo's `sources` section is an editorial RECAP only. The flat
 * ClaimsSection / PassagesSection in AskPage remain the authoritative citation
 * drill-down — do NOT try to dedupe the two; they serve different purposes.
 */
export default function MemoView({ memo }: { memo: Memo }) {
  return (
    <section aria-label="Professional reasoning memo" className="animate-rise space-y-5">
      {/* Bottom-line conclusion — verdict treatment + overall confidence. */}
      <div className="rule-verdict pl-5 sm:pl-7">
        <div className="flex flex-wrap items-center gap-3">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
            Bottom line
          </span>
          <ConfidenceChip confidence={memo.confidence_overall} />
        </div>
        <div className="mt-2 font-display text-[1.35rem] font-semibold leading-snug tracking-tight text-app sm:text-[1.5rem]">
          {renderAnswer(memo.summary, { glossary: true, dropCap: false })}
        </div>
        <p className="mt-3 text-[12px] leading-relaxed text-faint">
          Confidence levels reflect <span className="font-semibold text-muted">source corroboration</span>{" "}
          among independent secondary summaries — not verification against primary law. This memo is a
          research aid, not tax advice.
        </p>
      </div>

      {/* Editorial sections, in the order the backend supplied them. */}
      <div className="space-y-4">
        {memo.sections.map((section, i) => (
          <MemoSectionBlock key={`${section.kind}-${i}`} section={section} />
        ))}
      </div>
    </section>
  );
}
