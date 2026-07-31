import { ShieldCheck, CheckCheck, AlertTriangle, HelpCircle, SearchX } from "lucide-react";
import type { ClaimStatus } from "../lib/api";

type BadgeKind = ClaimStatus | "not_found";

interface StatusBadgeProps {
  status: BadgeKind;
  /**
   * For "verified": number of independent source families that agree. Renders
   * as "Corroborated — N sources" when the fact is NOT primary-backed. Optional:
   * when absent (or primaryBacked is true) the pill falls back gracefully.
   */
  sourceCount?: number;
  /**
   * True only when a PRIMARY tax-law authority (statute/treaty text, e.g. the IRS
   * treaty table) backs the fact — that alone earns the "Verified — primary
   * authority" pill with the reserved verified glow. When false, the fact is at
   * most "Corroborated — N sources" (independent secondary sources agree), which
   * is NOT the same as verified law.
   */
  primaryBacked?: boolean;
  className?: string;
}

const ICON_SIZE = 14;

/**
 * Bold-v2 corroboration pill. Crisp, high-contrast, slightly glowing on dark.
 * Status semantics are defined in CONTRACT.md.
 */
export default function StatusBadge({ status, sourceCount, primaryBacked = false, className = "" }: StatusBadgeProps) {
  let Icon = HelpCircle;
  let label = "Unconfirmed";
  // aria-label spells out the real meaning for screen readers when the visible
  // pill text alone could be mistaken (verified law vs. agreeing guides).
  let ariaLabel: string | undefined;
  // Self-contained pill styles so the badge reads correctly in light & dark.
  let classes =
    "bg-slate-500/15 text-slate-600 dark:text-slate-300 ring-1 ring-slate-500/30";

  switch (status) {
    case "verified": {
      if (primaryBacked) {
        // "Verified" is reserved for facts backed by PRIMARY authority (statute/
        // treaty text, e.g. the IRS treaty table). It alone gets the shield +
        // reserved verified glow.
        Icon = ShieldCheck;
        label = "Verified — primary authority";
        ariaLabel = "Verified by primary tax-law authority";
        classes =
          "bg-verified/15 text-verified ring-1 ring-verified/40 dark:shadow-[0_0_18px_-6px_rgba(34,197,94,0.55)]";
      } else {
        // Not primary-backed: N INDEPENDENT SECONDARY source families agree. That
        // is corroboration, NOT verified law — so it gets a visually distinct,
        // glow-free indigo pill and a double-check icon.
        Icon = CheckCheck;
        const n = sourceCount && sourceCount > 0 ? sourceCount : 0;
        label = n > 0 ? `Corroborated — ${n} source${n === 1 ? "" : "s"}` : "Corroborated";
        ariaLabel =
          n > 0
            ? `Corroborated by ${n} independent source${n === 1 ? "" : "s"} — not primary authority`
            : "Corroborated by independent sources — not primary authority";
        classes = "bg-primary/15 text-primary-2 ring-1 ring-primary/40";
      }
      break;
    }
    case "single_source":
      Icon = AlertTriangle;
      label = "Single source";
      classes = "bg-warn/15 text-warn ring-1 ring-warn/40";
      break;
    case "unverified":
      Icon = HelpCircle;
      label = "Unconfirmed";
      classes =
        "bg-slate-500/15 text-slate-600 dark:text-slate-300 ring-1 ring-slate-500/30";
      break;
    case "not_found":
      Icon = SearchX;
      label = "Not in your sources";
      classes =
        "bg-slate-500/20 text-slate-700 dark:text-slate-200 ring-1 ring-slate-500/35";
      break;
  }

  return (
    <span
      aria-label={ariaLabel}
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1",
        "text-xs font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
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
