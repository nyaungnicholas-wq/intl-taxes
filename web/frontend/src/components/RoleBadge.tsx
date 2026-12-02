import { ShieldCheck, Code2, UserRound } from "lucide-react";
import type { UserRole } from "../lib/api";

interface RoleBadgeProps {
  role: UserRole;
  className?: string;
}

/**
 * Small uppercase pill marking the signed-in user's role (ADMIN / DEV).
 * Admin reads as authoritative primary; dev as a quieter slate.
 */
export default function RoleBadge({ role, className = "" }: RoleBadgeProps) {
  const isAdmin = role === "admin";
  const isGuest = role === "guest";
  const Icon = isAdmin ? ShieldCheck : isGuest ? UserRound : Code2;
  return (
    <span
      title={isAdmin ? "Administrator" : isGuest ? "Guest (ask-only)" : "Developer"}
      className={[
        "inline-flex items-center gap-1 rounded-md px-2 py-0.5",
        "text-[10px] font-bold uppercase tracking-[0.12em] whitespace-nowrap",
        "ring-1 transition-colors duration-200",
        isAdmin
          ? "bg-primary/15 text-primary-2 ring-primary/40"
          : "bg-slate-500/15 text-muted ring-slate-500/30",
        className,
      ].join(" ")}
    >
      <Icon size={11} strokeWidth={2.75} aria-hidden="true" />
      {role}
    </span>
  );
}
