interface SourceChipProps {
  /** Family name, e.g. "PwC", "OECD", "World Bank". May be null/undefined for
   *  sources not yet mapped to a publisher family. */
  family: string | null | undefined;
  className?: string;
}

// Family brand colors (CONTRACT). Used as a subtle accent dot, not a logo.
const FAMILY_COLORS: Record<string, string> = {
  pwc: "#D04A02",
  ey: "#FFE600",
  oecd: "#0F4C81",
  imf: "#1F6FB2",
  "world bank": "#002244",
  worldbank: "#002244",
  deloitte: "#86BC25",
  "tax foundation": "#0B7285",
  eurostat: "#13287B",
  "trading economics": "#0E7C7B",
};

function colorFor(family: string): string {
  const key = family.trim().toLowerCase();
  return FAMILY_COLORS[key] ?? "#64748B"; // slate fallback
}

/** Human label for a possibly-missing family. */
const UNATTRIBUTED = "Unattributed";

/**
 * Bold-v2 source-family chip. Crisp mono label with a brand-colored dot that
 * gets a faint glow on dark — recognizable without a logo.
 */
export default function SourceChip({ family, className = "" }: SourceChipProps) {
  const label = family?.trim() ? family.trim() : UNATTRIBUTED;
  const dot = colorFor(label);
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-md px-2 py-0.5",
        "font-mono text-[11px] font-medium tracking-wide",
        "bg-surface-2 text-app border border-app",
        "transition-colors duration-200",
        className,
      ].join(" ")}
      title={label}
    >
      <span
        aria-hidden="true"
        className="h-2 w-2 rounded-full ring-1 ring-black/10 dark:ring-white/15"
        style={{ backgroundColor: dot, boxShadow: `0 0 8px -1px ${dot}` }}
      />
      <span>{label}</span>
    </span>
  );
}
