import type { ReactNode, HTMLAttributes } from "react";

interface CardProps extends HTMLAttributes<HTMLDivElement> {
  children: ReactNode;
  /** Enables row/card hover highlight + pointer cursor (use for clickable cards). */
  interactive?: boolean;
  className?: string;
}

/**
 * Bold-v2 surface container. Crisp hairline border on a deep surface, with a
 * subtle hover glow when interactive. Theme-aware via CSS variables.
 */
export default function Card({
  children,
  interactive = false,
  className = "",
  ...rest
}: CardProps) {
  return (
    <div
      className={[
        "rounded-xl border border-app bg-surface",
        "shadow-sm",
        "transition-all duration-200",
        interactive
          ? "cursor-pointer hover:border-primary/50 hover:-translate-y-0.5 hover:shadow-[0_8px_30px_-12px_rgba(59,107,255,0.45)]"
          : "",
        className,
      ].join(" ")}
      {...rest}
    >
      {children}
    </div>
  );
}
