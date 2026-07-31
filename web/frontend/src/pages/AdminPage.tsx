import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  ShieldHalf,
  Users,
  BarChart3,
  ScrollText,
  Settings2,
  UserPlus,
  Trash2,
  Loader2,
  AlertCircle,
  Inbox,
  RefreshCw,
  MessageSquare,
  Sparkles,
  ArrowLeftRight,
  LogIn,
  KeyRound,
  Mail,
  Cpu,
  Save,
  Check,
  Wifi,
  FlaskConical,
  Terminal,
  X,
} from "lucide-react";
import type { LucideProps } from "lucide-react";
import Card from "../components/Card";
import RoleBadge from "../components/RoleBadge";
import SettingsPage from "./SettingsPage";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";
import {
  adminUsers,
  adminAddUser,
  adminRemoveUser,
  adminAnalytics,
  adminAudit,
  adminGetSettings,
  adminSetSettings,
  type AdminUser,
  type AdminAnalytics,
  type AdminAuditEntry,
  type AdminSettings,
  type UserRole,
} from "../lib/api";
import { useAuth } from "../lib/auth";

// =============================================================================
// Admin Console — admin-only operations surface.
// Four internal sections: Users · Analytics · Audit · Settings.
// (Nav-level gating lives in App.tsx; this page assumes an admin viewer.)
// =============================================================================

type Section = "users" | "analytics" | "audit" | "settings";

interface SectionDef {
  id: Section;
  label: string;
  Icon: ComponentType<LucideProps>;
}

const SECTIONS: SectionDef[] = [
  { id: "users", label: "Users", Icon: Users },
  { id: "analytics", label: "Analytics", Icon: BarChart3 },
  { id: "audit", label: "Audit", Icon: ScrollText },
  { id: "settings", label: "Settings", Icon: Settings2 },
];

// -----------------------------------------------------------------------------
// Small shared bits
// -----------------------------------------------------------------------------

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Format an ISO-ish timestamp to a compact, readable absolute string. */
function fmtTs(ts: string): string {
  const ms = Date.parse(ts);
  if (!Number.isFinite(ms)) return ts || "—";
  const d = new Date(ms);
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** Section eyebrow + title block. */
function SectionHead({
  Icon,
  eyebrow,
  title,
  blurb,
  right,
}: {
  Icon: ComponentType<LucideProps>;
  eyebrow: string;
  title: string;
  blurb: string;
  right?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="max-w-2xl">
        <div className="flex items-center gap-2.5">
          <Icon
            size={18}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
            {eyebrow}
          </span>
        </div>
        <h2 className="mt-2 font-display text-2xl font-semibold tracking-tight text-app sm:text-3xl">
          {title}
        </h2>
        <p className="prose-tax mt-2 text-sm leading-relaxed text-muted">{blurb}</p>
      </div>
      {right && <div className="shrink-0">{right}</div>}
    </div>
  );
}

/** Centered loading state for a section body. */
function SectionLoading({ label }: { label: string }) {
  return (
    <Card className="mt-6 flex items-center justify-center gap-3 p-12 text-muted">
      <Loader2 size={18} strokeWidth={2.25} aria-hidden="true" className="animate-spin" />
      <span className="text-sm">{label}</span>
    </Card>
  );
}

/** Error state for a section body, with retry. */
function SectionError({
  message,
  onRetry,
  retrying,
}: {
  message: string;
  onRetry: () => void;
  retrying?: boolean;
}) {
  return (
    <Card className="mt-6 flex flex-col items-start gap-3 border-danger/40 p-5 sm:flex-row">
      <AlertCircle
        size={20}
        strokeWidth={2.25}
        aria-hidden="true"
        className="mt-0.5 shrink-0 text-danger"
      />
      <div className="min-w-0 flex-1">
        <h3 className="font-display text-lg font-semibold text-app">Couldn&apos;t load this</h3>
        <p className="mt-1 break-words text-sm text-muted">{message}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        disabled={retrying}
        className={[
          "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold",
          "border border-app bg-surface text-app",
          "transition-colors duration-200 hover:border-primary/60 hover:bg-primary/10",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
          "disabled:cursor-wait disabled:opacity-70",
        ].join(" ")}
      >
        <RefreshCw
          size={14}
          strokeWidth={2.5}
          aria-hidden="true"
          className={retrying ? "animate-spin" : ""}
        />
        Retry
      </button>
    </Card>
  );
}

// =============================================================================
// USERS
// =============================================================================

const ROLE_OPTIONS: { value: UserRole; label: string }[] = [
  { value: "dev", label: "Dev" },
  { value: "admin", label: "Admin" },
];

// Only ORG company domains may be added (mirrors the server allow-list). Personal
// domains like gmail.com are rejected here for instant feedback; the backend
// enforces the same rule regardless.
const ORG_DOMAINS = ["example.com", "example.org", "example.net", "example.co.uk", "example.com.au"];

function isOrgEmail(email: string): boolean {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  return at > 0 && ORG_DOMAINS.includes(e.slice(at + 1));
}

function UsersSection() {
  const { user } = useAuth();
  const myEmail = (user?.email ?? "").toLowerCase();

  const [rows, setRows] = useState<AdminUser[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);

  // Add-user form
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<UserRole>("dev");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  const [addOk, setAddOk] = useState<string | null>(null);

  // Per-row removal in flight (by email)
  const [removing, setRemoving] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setReloading(true);
    setError(null);
    try {
      const list = await adminUsers();
      list.sort((a, b) => a.email.localeCompare(b.email));
      setRows(list);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setReloading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const onAdd = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const email = newEmail.trim();
      if (!email || adding) return;
      if (!isOrgEmail(email)) {
        setAddError(`Only ORG company emails can be added (${ORG_DOMAINS.join(", ")}).`);
        return;
      }
      setAdding(true);
      setAddError(null);
      setAddOk(null);
      setRowError(null);
      try {
        const created = await adminAddUser(email, newRole);
        setAddOk(`${created.email} added as ${created.role}.`);
        setNewEmail("");
        setNewRole("dev");
        await load();
      } catch (err) {
        // Server validation surfaces here (e.g. non-ORG email rejected).
        setAddError(errMsg(err));
      } finally {
        setAdding(false);
      }
    },
    [newEmail, newRole, adding, load],
  );

  const onRemove = useCallback(
    async (email: string) => {
      const ok = window.confirm(
        `Remove ${email} from the access allow-list?\n\nThey will lose access on their next request.`,
      );
      if (!ok) return;
      setRemoving(email);
      setRowError(null);
      setAddOk(null);
      try {
        await adminRemoveUser(email);
        await load();
      } catch (err) {
        // The API blocks removing yourself — surface that detail verbatim.
        setRowError(errMsg(err));
      } finally {
        setRemoving(null);
      }
    },
    [load],
  );

  return (
    <div className="animate-rise">
      <SectionHead
        Icon={Users}
        eyebrow="Access control"
        title="Allow-listed users"
        blurb="Everyone who can sign in to TaxLens. Add a colleague by their ORG email, set their role, or revoke access. You can't remove your own account."
        right={
          rows !== null && !error ? (
            <span className="inline-flex items-center rounded-full border border-app bg-app/40 px-3 py-1 font-mono text-xs font-semibold text-muted tnum">
              {rows.length} {rows.length === 1 ? "user" : "users"}
            </span>
          ) : null
        }
      />

      {/* Add-user form */}
      <Card className="mt-6 p-5">
        <form onSubmit={onAdd} className="flex flex-col gap-3 sm:flex-row sm:items-end">
          <div className="flex-1">
            <label
              htmlFor="admin-add-email"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
            >
              Email
            </label>
            <input
              id="admin-add-email"
              type="email"
              autoComplete="off"
              spellCheck={false}
              value={newEmail}
              onChange={(e) => {
                setNewEmail(e.target.value);
                if (addError) setAddError(null);
                if (addOk) setAddOk(null);
              }}
              placeholder="name@example.com"
              className={[
                "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-app",
                "placeholder:text-faint",
                "transition-colors duration-200",
                "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
                addError ? "border-danger/60" : "border-app focus:border-primary/60",
              ].join(" ")}
            />
            <p
              className={[
                "mt-1.5 text-[11px] leading-relaxed",
                newEmail.trim() && !isOrgEmail(newEmail) ? "text-danger" : "text-faint",
              ].join(" ")}
            >
              {newEmail.trim() && !isOrgEmail(newEmail)
                ? "Not an ORG email — only ORG company domains can be added."
                : `ORG company emails only · ${ORG_DOMAINS.join(", ")}`}
            </p>
          </div>

          <div className="sm:w-40">
            <label
              htmlFor="admin-add-role"
              className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
            >
              Role
            </label>
            <select
              id="admin-add-role"
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as UserRole)}
              className={[
                "w-full cursor-pointer rounded-lg border border-app bg-surface-2 px-3 py-2 text-sm font-semibold text-app",
                "transition-colors duration-200 hover:border-primary/40",
                "focus:outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
              ].join(" ")}
            >
              {ROLE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>

          <button
            type="submit"
            disabled={adding || !newEmail.trim() || !isOrgEmail(newEmail)}
            className={[
              "inline-flex h-[42px] cursor-pointer items-center justify-center gap-2 rounded-lg px-4 text-sm font-semibold",
              "border border-primary bg-primary text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]",
              "transition-all duration-200 hover:bg-primary-2",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
              "disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none",
            ].join(" ")}
          >
            {adding ? (
              <Loader2 size={15} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
            ) : (
              <UserPlus size={15} strokeWidth={2.5} aria-hidden="true" />
            )}
            {adding ? "Adding…" : "Add user"}
          </button>
        </form>

        {/* Form feedback */}
        {addError && (
          <p className="mt-3 flex items-start gap-2 text-sm text-danger">
            <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span className="break-words">{addError}</span>
          </p>
        )}
        {addOk && (
          <p className="mt-3 flex items-start gap-2 text-sm text-verified">
            <Check size={15} strokeWidth={2.5} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>{addOk}</span>
          </p>
        )}
      </Card>

      {/* Row-level error (e.g. blocked self-removal) */}
      {rowError && (
        <p className="mt-4 flex items-start gap-2 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-sm text-danger">
          <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
          <span className="break-words">{rowError}</span>
        </p>
      )}

      {/* Users table */}
      {error ? (
        <SectionError message={error} onRetry={() => void load()} retrying={reloading} />
      ) : rows === null ? (
        <SectionLoading label="Loading users…" />
      ) : rows.length === 0 ? (
        <Card className="mt-6 flex flex-col items-center gap-2 p-10 text-center">
          <Inbox size={26} strokeWidth={1.75} aria-hidden="true" className="text-faint" />
          <p className="font-display text-lg font-semibold text-app">No users yet</p>
          <p className="text-sm text-muted">Add the first colleague using the form above.</p>
        </Card>
      ) : (
        <Card className="mt-6 overflow-hidden p-0">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-app bg-surface-2/60">
                  <th className="px-4 py-3 text-xs font-bold uppercase tracking-[0.08em] text-muted">
                    Email
                  </th>
                  <th className="px-4 py-3 text-xs font-bold uppercase tracking-[0.08em] text-muted">
                    <InlineExplain term="User role (admin vs dev)">Role</InlineExplain>
                  </th>
                  <th className="px-4 py-3 text-xs font-bold uppercase tracking-[0.08em] text-muted">
                    Added
                  </th>
                  <th className="px-4 py-3 text-right text-xs font-bold uppercase tracking-[0.08em] text-muted">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((u) => {
                  const isSelf = u.email.toLowerCase() === myEmail;
                  const isRemoving = removing === u.email;
                  return (
                    <tr
                      key={u.email}
                      className="border-b border-hairline transition-colors duration-150 last:border-0 hover:bg-primary/[0.04]"
                    >
                      <td className="px-4 py-3">
                        <span className="font-mono text-[13px] text-app" title={u.email}>
                          {u.email}
                        </span>
                        {isSelf && (
                          <span className="ml-2 rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-primary-2">
                            You
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <RoleBadge role={u.role} />
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className="whitespace-nowrap font-mono text-xs text-muted tnum"
                          title={`${fmtTs(u.added_at)}${u.added_by ? ` · by ${u.added_by}` : ""}`}
                        >
                          {fmtTs(u.added_at)}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <button
                          type="button"
                          onClick={() => void onRemove(u.email)}
                          disabled={isSelf || isRemoving}
                          aria-label={`Remove ${u.email}`}
                          title={isSelf ? "You can't remove your own account" : `Remove ${u.email}`}
                          className={[
                            "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-xs font-semibold",
                            "border border-app bg-surface text-muted",
                            "transition-colors duration-200",
                            "hover:border-danger/50 hover:bg-danger/10 hover:text-danger",
                            "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/60",
                            "disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:border-app disabled:hover:bg-surface disabled:hover:text-muted",
                          ].join(" ")}
                        >
                          {isRemoving ? (
                            <Loader2 size={13} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
                          ) : (
                            <Trash2 size={13} strokeWidth={2.25} aria-hidden="true" />
                          )}
                          Remove
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// =============================================================================
// ANALYTICS
// =============================================================================

// Map known totals keys → label + icon. Unknown keys fall back gracefully.
const KPI_META: Record<string, { label: string; Icon: ComponentType<LucideProps> }> = {
  asks: { label: "Questions asked", Icon: MessageSquare },
  explains: { label: "Explanations", Icon: Sparkles },
  treaties: { label: "Treaty lookups", Icon: ArrowLeftRight },
  logins: { label: "Sign-ins", Icon: LogIn },
};

function prettyKey(k: string): string {
  return k.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function KpiCard({
  label,
  value,
  Icon,
  index,
}: {
  label: string;
  value: number;
  Icon: ComponentType<LucideProps>;
  index: number;
}) {
  return (
    <Card
      className="animate-rise p-5"
      style={{ animationDelay: `${Math.min(index, 8) * 40}ms` }}
    >
      <div className="flex items-center gap-2 text-muted">
        <Icon size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
        <span className="text-xs font-semibold uppercase tracking-[0.1em]">{label}</span>
      </div>
      <p className="mt-3 font-mono text-3xl font-semibold tracking-tight text-app tnum">
        {value.toLocaleString()}
      </p>
    </Card>
  );
}

/** A labelled horizontal bar row (for top-queries / by-user lists). */
function BarRow({
  label,
  count,
  max,
  index,
  mono,
}: {
  label: string;
  count: number;
  max: number;
  index: number;
  mono?: boolean;
}) {
  const pct = max > 0 ? Math.max(4, Math.round((count / max) * 100)) : 0;
  return (
    <li
      className="animate-rise"
      style={{ animationDelay: `${Math.min(index, 12) * 25}ms` }}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span
          className={[
            "min-w-0 truncate text-sm text-app",
            mono ? "font-mono text-[13px]" : "",
          ].join(" ")}
          title={label}
        >
          {label}
        </span>
        <span className="shrink-0 font-mono text-xs font-semibold text-muted tnum">
          {count.toLocaleString()}
        </span>
      </div>
      <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-surface-2">
        <div
          className="h-full rounded-full bg-primary/70 transition-[width] duration-500"
          style={{ width: `${pct}%` }}
        />
      </div>
    </li>
  );
}

function AnalyticsSection() {
  const [data, setData] = useState<AdminAnalytics | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await adminAnalytics());
    } catch (err) {
      setError(errMsg(err));
      setData(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Order KPI cards: known keys first (in a sensible order), then any extras.
  const kpis = useMemo(() => {
    if (!data) return [];
    const totals = data.totals ?? {};
    const known = Object.keys(KPI_META).filter((k) => k in totals);
    const extra = Object.keys(totals).filter((k) => !(k in KPI_META));
    return [...known, ...extra].map((k) => ({
      key: k,
      value: Number(totals[k] ?? 0),
      label: KPI_META[k]?.label ?? prettyKey(k),
      Icon: KPI_META[k]?.Icon ?? BarChart3,
    }));
  }, [data]);

  const topMax = useMemo(
    () => (data?.top_queries ?? []).reduce((m, q) => Math.max(m, q.count), 0),
    [data],
  );
  const userMax = useMemo(
    () => (data?.by_user ?? []).reduce((m, q) => Math.max(m, q.count), 0),
    [data],
  );

  return (
    <div className="animate-rise">
      <SectionHead
        Icon={BarChart3}
        eyebrow="Usage"
        title="Analytics"
        blurb="How TaxLens is being used — total activity, the most-asked questions, and the busiest users."
        right={
          data ? (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-app bg-app/40 px-3 py-1 font-mono text-xs font-semibold text-muted tnum">
              <Users size={13} strokeWidth={2.25} aria-hidden="true" />
              {data.user_count.toLocaleString()} {data.user_count === 1 ? "user" : "users"}
            </span>
          ) : null
        }
      />

      {error ? (
        <SectionError message={error} onRetry={() => void load()} retrying={loading} />
      ) : data === null ? (
        <SectionLoading label="Loading analytics…" />
      ) : (
        <>
          {/* KPI cards */}
          {kpis.length > 0 ? (
            <div className="mt-6 grid grid-cols-2 gap-4 lg:grid-cols-4">
              {kpis.map((k, i) => (
                <KpiCard key={k.key} label={k.label} value={k.value} Icon={k.Icon} index={i} />
              ))}
            </div>
          ) : (
            <Card className="mt-6 p-6 text-sm text-muted">No activity recorded yet.</Card>
          )}

          {/* Lists */}
          <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {/* Top queries */}
            <Card className="p-5">
              <div className="flex items-center gap-2 border-b border-hairline pb-3">
                <MessageSquare size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
                <h3 className="font-display text-lg font-semibold text-app">Top queries</h3>
              </div>
              {data.top_queries.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">No queries yet.</p>
              ) : (
                <ul className="mt-4 space-y-3.5">
                  {data.top_queries.map((q, i) => (
                    <BarRow key={`${q.query}-${i}`} label={q.query} count={q.count} max={topMax} index={i} />
                  ))}
                </ul>
              )}
            </Card>

            {/* By user */}
            <Card className="p-5">
              <div className="flex items-center gap-2 border-b border-hairline pb-3">
                <Users size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
                <h3 className="font-display text-lg font-semibold text-app">By user</h3>
              </div>
              {data.by_user.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">No per-user activity yet.</p>
              ) : (
                <ul className="mt-4 space-y-3.5">
                  {data.by_user.map((u, i) => (
                    <BarRow key={`${u.email}-${i}`} label={u.email} count={u.count} max={userMax} index={i} mono />
                  ))}
                </ul>
              )}
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

// =============================================================================
// AUDIT
// =============================================================================

/** Action → accent color hint for the audit table. */
function actionTone(action: string): string {
  const a = action.toLowerCase();
  if (a.includes("remove") || a.includes("delete") || a.includes("deny") || a.includes("fail")) {
    return "text-danger";
  }
  if (a.includes("add") || a.includes("create") || a.includes("login") || a.includes("verify")) {
    return "text-verified";
  }
  if (a.includes("settings") || a.includes("update") || a.includes("set")) {
    return "text-accent";
  }
  return "text-primary-2";
}

function AuditSection() {
  const [rows, setRows] = useState<AdminAuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setRows(await adminAudit());
    } catch (err) {
      setError(errMsg(err));
      setRows(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <div className="animate-rise">
      <SectionHead
        Icon={ScrollText}
        eyebrow="Trail"
        title="Audit log"
        blurb="A chronological record of admin actions and access events. Most recent first."
        right={
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className={[
              "inline-flex cursor-pointer items-center gap-2 rounded-lg px-3.5 py-2 text-sm font-semibold",
              "border border-app bg-surface text-app shadow-sm",
              "transition-all duration-200 hover:border-primary/60 hover:bg-primary/10 hover:text-primary dark:hover:text-primary-2",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
              "disabled:cursor-wait disabled:opacity-70",
            ].join(" ")}
          >
            <RefreshCw size={14} strokeWidth={2.5} aria-hidden="true" className={loading ? "animate-spin" : ""} />
            Refresh
          </button>
        }
      />

      {error ? (
        <SectionError message={error} onRetry={() => void load()} retrying={loading} />
      ) : rows === null ? (
        <SectionLoading label="Loading audit log…" />
      ) : rows.length === 0 ? (
        <Card className="mt-6 flex flex-col items-center gap-2 p-10 text-center">
          <Inbox size={26} strokeWidth={1.75} aria-hidden="true" className="text-faint" />
          <p className="font-display text-lg font-semibold text-app">Nothing logged yet</p>
          <p className="text-sm text-muted">Admin actions and sign-ins will appear here.</p>
        </Card>
      ) : (
        <Card className="mt-6 overflow-hidden p-0">
          <div className="max-h-[34rem] overflow-auto">
            <table className="w-full border-collapse text-left font-mono text-[12.5px]">
              <thead className="sticky top-0 z-10">
                <tr className="border-b border-app bg-surface-2">
                  <th className="px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                    Time
                  </th>
                  <th className="px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                    User
                  </th>
                  <th className="px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                    Action
                  </th>
                  <th className="px-4 py-2.5 text-[10px] font-bold uppercase tracking-[0.1em] text-muted">
                    Detail
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr
                    key={`${r.ts}-${i}`}
                    className="border-b border-hairline transition-colors duration-150 last:border-0 hover:bg-primary/[0.04]"
                  >
                    <td className="whitespace-nowrap px-4 py-2 text-faint tnum" title={r.ts}>
                      {fmtTs(r.ts)}
                    </td>
                    <td className="whitespace-nowrap px-4 py-2 text-muted" title={r.email}>
                      {r.email || "—"}
                    </td>
                    <td className={["whitespace-nowrap px-4 py-2 font-semibold", actionTone(r.action)].join(" ")}>
                      {r.action}
                    </td>
                    <td className="px-4 py-2 text-app">
                      <span className="block max-w-[40rem] break-words text-muted">{r.detail || "—"}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="border-t border-app bg-surface-2/60 px-4 py-2 text-[11px] text-faint">
            Showing {rows.length} most-recent {rows.length === 1 ? "entry" : "entries"}.
          </div>
        </Card>
      )}
    </div>
  );
}

// =============================================================================
// SETTINGS
// =============================================================================

/** A status badge for a configured/active flag (present vs missing). */
function FlagBadge({
  on,
  Icon,
  onLabel,
  offLabel,
}: {
  on: boolean;
  Icon: ComponentType<LucideProps>;
  onLabel: string;
  offLabel: string;
}) {
  return (
    <span
      className={[
        "inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold uppercase tracking-[0.06em] ring-1",
        on
          ? "bg-verified/15 text-verified ring-verified/40 dark:shadow-[0_0_16px_-6px_rgba(34,197,94,0.55)]"
          : "bg-slate-500/15 text-muted ring-slate-500/30",
      ].join(" ")}
    >
      <Icon size={13} strokeWidth={2.5} aria-hidden="true" />
      {on ? onLabel : offLabel}
    </span>
  );
}

function SettingsSection() {
  const [settings, setSettings] = useState<AdminSettings | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const [model, setModel] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await adminGetSettings();
      setSettings(s);
      setModel(s.gemini_model ?? "");
    } catch (err) {
      setError(errMsg(err));
      setSettings(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dirty = settings !== null && model.trim() !== "" && model.trim() !== settings.gemini_model;

  const onSave = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const gemini_model = model.trim();
      if (!gemini_model || saving || !dirty) return;
      setSaving(true);
      setSaveError(null);
      setSaveOk(false);
      try {
        const updated = await adminSetSettings({ gemini_model });
        setSettings(updated);
        setModel(updated.gemini_model ?? "");
        setSaveOk(true);
      } catch (err) {
        setSaveError(errMsg(err));
      } finally {
        setSaving(false);
      }
    },
    [model, saving, dirty],
  );

  return (
    <div className="animate-rise">
      <SectionHead
        Icon={Settings2}
        eyebrow="Configuration"
        title="Server settings"
        blurb="The model and live/demo posture of the backend. API keys and SMTP credentials are managed with the taxkb CLI — not here."
      />

      {error ? (
        <SectionError message={error} onRetry={() => void load()} retrying={loading} />
      ) : settings === null ? (
        <SectionLoading label="Loading settings…" />
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
          {/* Status / posture */}
          <Card className="p-5">
            <div className="flex items-center gap-2 border-b border-hairline pb-3">
              <Cpu size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
              <h3 className="font-display text-lg font-semibold text-app">Status</h3>
            </div>

            <dl className="mt-4 space-y-4">
              <div className="flex items-center justify-between gap-3">
                <dt className="text-sm text-muted">
                  <InlineExplain term="Live vs Demo mode">Mode</InlineExplain>
                </dt>
                <dd>
                  <FlagBadge
                    on={settings.live}
                    Icon={settings.live ? Wifi : FlaskConical}
                    onLabel="Live"
                    offLabel="Demo"
                  />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-sm text-muted">
                  <KeyRound size={14} strokeWidth={2.25} aria-hidden="true" /> Gemini key
                </dt>
                <dd>
                  <FlagBadge on={settings.has_gemini_key} Icon={KeyRound} onLabel="Present" offLabel="Missing" />
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3">
                <dt className="flex items-center gap-1.5 text-sm text-muted">
                  <Mail size={14} strokeWidth={2.25} aria-hidden="true" />{" "}
                  <InlineExplain term="Email two-factor authentication (2FA)">Email 2FA</InlineExplain>
                </dt>
                <dd>
                  <FlagBadge on={settings.email_2fa} Icon={Mail} onLabel="Configured" offLabel="Not set" />
                </dd>
              </div>
              {settings.smtp_user && (
                <div className="flex items-center justify-between gap-3">
                  <dt className="text-sm text-muted">SMTP user</dt>
                  <dd className="truncate font-mono text-xs text-app" title={settings.smtp_user}>
                    {settings.smtp_user}
                  </dd>
                </div>
              )}
            </dl>

            <p className="mt-5 flex items-start gap-2 rounded-lg border border-app bg-surface-2/60 px-3 py-2.5 text-xs leading-relaxed text-muted">
              <Terminal size={14} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0 text-faint" />
              <span>
                API keys and SMTP credentials are set via the{" "}
                <code className="rounded bg-app/50 px-1 py-0.5 font-mono text-[11px] text-app">taxkb</code> CLI,
                not from this console.
              </span>
            </p>
          </Card>

          {/* Model editor */}
          <Card className="p-5">
            <div className="flex items-center gap-2 border-b border-hairline pb-3">
              <Cpu size={15} strokeWidth={2.25} aria-hidden="true" className="text-primary dark:text-primary-2" />
              <h3 className="font-display text-lg font-semibold text-app">Gemini model</h3>
            </div>

            <form onSubmit={onSave} className="mt-4">
              <label
                htmlFor="admin-gemini-model"
                className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
              >
                Model name
              </label>
              <input
                id="admin-gemini-model"
                type="text"
                autoComplete="off"
                spellCheck={false}
                value={model}
                onChange={(e) => {
                  setModel(e.target.value);
                  if (saveError) setSaveError(null);
                  if (saveOk) setSaveOk(false);
                }}
                placeholder="gemini-1.5-flash"
                className={[
                  "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-app",
                  "placeholder:text-faint transition-colors duration-200",
                  "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
                  saveError ? "border-danger/60" : "border-app focus:border-primary/60",
                ].join(" ")}
              />
              <p className="mt-1.5 font-mono text-[11px] text-faint">
                current: {settings.gemini_model || "—"}
              </p>

              <div className="mt-4 flex items-center gap-3">
                <button
                  type="submit"
                  disabled={saving || !dirty}
                  className={[
                    "inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold",
                    "border border-primary bg-primary text-white shadow-[0_0_24px_-8px_rgba(59,107,255,0.7)]",
                    "transition-all duration-200 hover:bg-primary-2",
                    "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
                    "disabled:cursor-not-allowed disabled:opacity-60 disabled:shadow-none",
                  ].join(" ")}
                >
                  {saving ? (
                    <Loader2 size={15} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
                  ) : (
                    <Save size={15} strokeWidth={2.5} aria-hidden="true" />
                  )}
                  {saving ? "Saving…" : "Save"}
                </button>

                {dirty && !saving && (
                  <button
                    type="button"
                    onClick={() => {
                      setModel(settings.gemini_model ?? "");
                      setSaveError(null);
                    }}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-2 text-sm font-semibold text-muted transition-colors duration-200 hover:text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
                  >
                    <X size={14} strokeWidth={2.5} aria-hidden="true" />
                    Reset
                  </button>
                )}

                {saveOk && (
                  <span className="inline-flex items-center gap-1.5 text-sm font-semibold text-verified">
                    <Check size={15} strokeWidth={2.5} aria-hidden="true" />
                    Saved
                  </span>
                )}
              </div>

              {saveError && (
                <p className="mt-3 flex items-start gap-2 text-sm text-danger">
                  <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
                  <span className="break-words">{saveError}</span>
                </p>
              )}
            </form>
          </Card>
        </div>
      )}
    </div>
  );
}

// =============================================================================
// PAGE
// =============================================================================

// Short, deterministic description of each admin tab — feeds the AI assistant's
// live page summary so the Copilot dock is useful with zero backend calls.
const SECTION_SUMMARY: Record<Section, string> = {
  users:
    "The access allow-list: every colleague who can sign in, their role (admin or dev), and controls to add or revoke access by ORG email.",
  analytics:
    "Usage analytics: total activity, the most-asked questions, and the busiest users.",
  audit:
    "The audit log — a chronological trail of admin actions and access events, most recent first.",
  settings:
    "Server settings: the backend model, live/demo posture, Gemini key and email 2FA status, plus per-user bring-your-own-key LLM keys.",
};

export default function AdminPage() {
  const [section, setSection] = useState<Section>("users");

  // Register what's on screen with the per-page AI assistant (contract §8).
  // The page-level state that matters is the active admin tab; each section
  // component loads its own data, so the summary keys off `section` only.
  usePageAssistant({
    page: "admin",
    title: "Admin console — access, usage, audit & settings",
    summary: `Admin console, ${section} tab. ${SECTION_SUMMARY[section]}`,
    data: { section },
  });

  return (
    <section className="py-10">
      {/* ---- Page header --------------------------------------------- */}
      <header className="animate-rise">
        <div className="flex items-center gap-2.5">
          <ShieldHalf
            size={22}
            strokeWidth={2.25}
            aria-hidden="true"
            className="text-primary dark:text-primary-2"
          />
          <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
            Admin console
          </span>
        </div>
        <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
          Administration
        </h1>
        <p className="prose-tax mt-4 max-w-2xl text-[15px] leading-relaxed text-muted">
          Manage who can access TaxLens, review usage and the{" "}
          <InlineExplain term="Audit log">audit trail</InlineExplain>, and tune the backend.
        </p>
      </header>

      {/* ---- Section tabs -------------------------------------------- */}
      <div
        role="tablist"
        aria-label="Admin sections"
        className="flex flex-wrap gap-2 border-b border-app pb-px"
      >
        {SECTIONS.map(({ id, label, Icon }) => {
          const active = section === id;
          return (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSection(id)}
              className={[
                "inline-flex cursor-pointer items-center gap-2 rounded-t-lg border-b-2 px-3.5 py-2.5 text-sm font-semibold",
                "transition-colors duration-200",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]",
                active
                  ? "border-primary text-app"
                  : "border-transparent text-muted hover:text-app",
              ].join(" ")}
            >
              <Icon size={15} strokeWidth={2.25} aria-hidden="true" className={active ? "text-primary dark:text-primary-2" : ""} />
              {label}
            </button>
          );
        })}
      </div>

      {/* ---- Active section ------------------------------------------ */}
      <div className="mt-8">
        {section === "users" && <UsersSection />}
        {section === "analytics" && <AnalyticsSection />}
        {section === "audit" && <AuditSection />}
        {section === "settings" && (
          <div className="space-y-12">
            <SettingsSection />
            {/* BYOK per-user LLM keys, merged into the Admin → Settings section. */}
            <div className="border-t border-app pt-10">
              <h2 className="font-display text-2xl font-semibold tracking-tight text-app">
                API keys (<InlineExplain term="Bring-your-own-key (BYOK)">bring-your-own-key</InlineExplain>)
              </h2>
              <p className="prose-tax mt-1 max-w-2xl text-sm leading-relaxed text-muted">
                Your own LLM key for AI-written answers — stored encrypted, only ever shown masked.
                Without one, TaxLens stays in{" "}
                <InlineExplain term="Grounded mode">grounded mode</InlineExplain> (citations,
                corroboration, worked examples).
              </p>
              <div className="mt-6">
                <SettingsPage embedded />
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
