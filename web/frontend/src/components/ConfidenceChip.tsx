import { ShieldCheck, ShieldQuestion, ShieldAlert } from "lucide-react";
import type { MemoConfidence } from "../lib/api";

interface ConfidenceChipProps {
  confidence: MemoConfidence;
  className?: string;
}

const ICON_SIZE = 13;

/**
 * Memo corroboration pill. The level measures SOURCE CORROBORATION — how many
 * independent secondary sources back the section — NOT legal certainty. The labels
 * say "corroborated"/"sourced" rather than "confidence" so a memo section never reads
 * as a verified legal conclusion. high -> verified-green, medium -> accent/amber,
 * low -> slate. Deliberately distinct from the claim-level StatusBadge.
 */
export default function ConfidenceChip({ confidence, className = "" }: ConfidenceChipProps) {
  let Icon = ShieldQuestion;
  let label = "Thinly sourced";
  let classes = "bg-slate-500/15 text-muted ring-1 ring-slate-500/30";

  switch (confidence) {
    case "high":
      Icon = ShieldCheck;
      label = "Well corroborated";
      classes = "bg-verified/15 text-verified ring-1 ring-verified/40";
      break;
    case "medium":
      Icon = ShieldAlert;
      label = "Partly corroborated";
      classes = "bg-accent/15 text-accent ring-1 ring-accent/40";
      break;
    case "low":
      Icon = ShieldQuestion;
      label = "Thinly sourced";
      classes = "bg-slate-500/15 text-muted ring-1 ring-slate-500/30";
      break;
  }

  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5",
        "font-mono text-[11px] font-semibold uppercase tracking-[0.08em] whitespace-nowrap",
        "transition-colors duration-200",
        classes,
        className,
      ].join(" ")}
    >
      <Icon size={ICON_SIZE} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}
