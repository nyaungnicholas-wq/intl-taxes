import { Type, Sparkles } from "lucide-react";
import { useReading } from "../lib/reading";

/**
 * Compact header control that flips the reading register between the
 * professional tax voice ("pro") and Plain English ("plain"). Mirrors
 * ThemeToggle's shape/token classes. The icon reflects the CURRENT level:
 * Type = professional prose, Sparkles = plain/simplified.
 */
export function ReadingLevelToggle({ className = "" }: { className?: string }) {
  const { level, toggle } = useReading();
  const isPlain = level === "plain";

  return (
    <button
      type="button"
      onClick={toggle}
      aria-pressed={isPlain}
      aria-label={isPlain ? "Reading level: Plain English" : "Reading level: Professional"}
      title={isPlain ? "Plain English" : "Professional"}
      className={[
        "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-2.5",
        "border border-app bg-surface text-app text-xs font-medium",
        "cursor-pointer transition-all duration-200",
        "hover:border-primary/60 hover:text-primary-2 hover:shadow-[0_0_18px_-6px_rgba(59,107,255,0.6)]",
        className,
      ].join(" ")}
    >
      {isPlain ? (
        <Sparkles size={16} aria-hidden="true" />
      ) : (
        <Type size={16} aria-hidden="true" />
      )}
      <span>{isPlain ? "Plain" : "Pro"}</span>
    </button>
  );
}
