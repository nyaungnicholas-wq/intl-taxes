import { lazy, Suspense, useEffect, useState } from "react";
import type { ComponentType } from "react";
import {
  Scale,
  ShieldCheck,
  LogOut,
  Loader2,
  Newspaper,
  Columns,
  ArrowLeftRight,
  Workflow,
  Network,
  Bell,
  ShieldHalf,
  Terminal,
  Table2,
} from "lucide-react";
import type { LucideProps } from "lucide-react";
import ThemeToggle from "./components/ThemeToggle";
import ModePill from "./components/ModePill";
import RoleBadge from "./components/RoleBadge";
// Eager pages: every signed-in user lands on Ask, and these lightweight tabs are
// part of the core reading flow — keep them in the main chunk to avoid a spinner
// on the common path.
import AskPage from "./pages/AskPage";
import SourcesPage from "./pages/SourcesPage";
import BrowsePage from "./pages/BrowsePage";
import FeedPage from "./pages/FeedPage";
import LoginPage from "./pages/LoginPage";
import LandingPage from "./pages/LandingPage";
import { getHealth, getAlerts, markAlertsSeen, type AuthUser } from "./lib/api";
import { AuthProvider, useAuth } from "./lib/auth";
import { ReadingProvider } from "./lib/reading";
import { ProfileProvider, useProfile } from "./lib/profile";
import { ReadingLevelToggle } from "./components/ReadingLevelToggle";
import { AssistantProvider } from "./components/assistant/AssistantProvider";
import { CopilotDock } from "./components/assistant/CopilotDock";
import { AssistantLauncher } from "./components/assistant/AssistantLauncher";

// Lazy pages/widgets: heavy and/or role-gated. Splitting these into their own
// chunks means non-admins never download Admin/Dev code, and the agent console +
// onboarding tour only load when actually opened — shrinking the first-load
// bundle. Default-exported pages lazy-load directly; the named-export widgets are
// mapped to a default in the dynamic import.
const ExplorePage = lazy(() => import("./pages/ExplorePage"));
const ComparePage = lazy(() => import("./pages/ComparePage"));
const TreatyPage = lazy(() => import("./pages/TreatyPage"));
const ScenarioPage = lazy(() => import("./pages/ScenarioPage"));
const StructurePage = lazy(() => import("./pages/StructurePage"));
const FollowsPage = lazy(() => import("./pages/FollowsPage"));
const AdminPage = lazy(() => import("./pages/AdminPage"));
const DevPage = lazy(() => import("./pages/DevPage"));
const AgentLauncher = lazy(() =>
  import("./components/agent/AgentLauncher").then((m) => ({
    default: m.AgentLauncher,
  })),
);
const OnboardingTour = lazy(() =>
  import("./components/onboarding/OnboardingTour").then((m) => ({
    default: m.OnboardingTour,
  })),
);

type Tab =
  | "ask"
  | "sources"
  | "browse"
  | "explore"
  | "feed"
  | "compare"
  | "treaty"
  | "scenario"
  | "structure"
  | "follows"
  | "admin"
  | "dev";

interface NavItem {
  id: Tab;
  label: string;
  Icon?: ComponentType<LucideProps>;
  /** Role gate — return true when this tab should be visible for the user. */
  show?: (user: AuthUser | null) => boolean;
}

const NAV: NavItem[] = [
  { id: "ask", label: "Ask" },
  { id: "sources", label: "Sources" },
  { id: "browse", label: "Browse" },
  { id: "explore", label: "Explore", Icon: Table2 },
  { id: "structure", label: "Structure", Icon: Network },
  { id: "feed", label: "Feed", Icon: Newspaper },
  { id: "follows", label: "Follows", Icon: Bell },
  { id: "compare", label: "Compare", Icon: Columns },
  { id: "treaty", label: "Treaty", Icon: ArrowLeftRight },
  { id: "scenario", label: "Scenario", Icon: Workflow },
  {
    id: "admin",
    label: "Admin",
    Icon: ShieldHalf,
    show: (u) => u?.role === "admin",
  },
  {
    id: "dev",
    label: "Dev",
    Icon: Terminal,
    show: (u) => u?.role === "admin" || u?.role === "dev",
  },
];

// -----------------------------------------------------------------------------
// Branded splash — shown while the session is being restored.
// -----------------------------------------------------------------------------
function Splash() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-app text-app">
      <div className="flex flex-col items-center gap-4">
        <span className="relative inline-flex h-12 w-12 items-center justify-center rounded-xl bg-primary text-white glow-primary">
          <Scale size={26} strokeWidth={2.25} aria-hidden="true" />
          <ShieldCheck
            size={15}
            strokeWidth={3}
            aria-hidden="true"
            className="absolute -bottom-1.5 -right-1.5 rounded-full bg-verified p-0.5 text-white ring-2 ring-[color:var(--bg)]"
          />
        </span>
        <span className="font-serif text-2xl font-semibold tracking-tight text-app">
          TaxLens
        </span>
        <span className="flex items-center gap-2 text-sm text-muted">
          <Loader2 size={15} className="animate-spin" aria-hidden="true" />
          Restoring your session…
        </span>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Lightweight fallback shown while a lazily-loaded page chunk is fetched. Kept
// minimal and token-styled so it reads as a brief loading beat, not a full splash.
// -----------------------------------------------------------------------------
function PageFallback() {
  return (
    <div
      className="flex min-h-[60vh] items-center justify-center text-muted"
      role="status"
      aria-live="polite"
    >
      <Loader2 size={20} className="animate-spin" aria-hidden="true" />
      <span className="ml-2 text-sm">Loading…</span>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Personalized header greeting — tasteful, token-styled. Renders NOTHING when the
// profile is absent (not loaded / on error), so the header never shows a stub.
// Must be rendered inside <ProfileProvider>.
// -----------------------------------------------------------------------------
function HeaderGreeting() {
  const { profile } = useProfile();
  if (!profile) return null;

  const name = profile.display_name?.trim();
  const role = profile.role_title?.trim();
  if (!name && !role) return null;

  return (
    <div
      className="hidden min-w-0 items-baseline gap-1.5 rounded-lg px-1 lg:flex"
      title={role ? `${name || "Signed in"} · ${role}` : name}
    >
      {name && (
        <span className="truncate text-sm font-semibold text-app">
          Hi, {name}
        </span>
      )}
      {role && (
        <span className="truncate text-xs font-medium text-muted">
          {role}
        </span>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// Follow-alert bell — unseen law-change/news alert count for the user's followed
// countries. Fetched ONCE on mount (no polling); renders nothing at zero or on
// error, so the header never shows a stub. Clicking marks the alerts seen.
// -----------------------------------------------------------------------------
function AlertBell() {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let cancelled = false;
    getAlerts()
      .then((alerts) => {
        if (!cancelled) setCount(alerts.length);
      })
      .catch(() => {
        /* no follows / endpoint unreachable — stay hidden */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (count === 0) return null;
  return (
    <button
      type="button"
      onClick={() => {
        setCount(0);
        void markAlertsSeen().catch(() => {
          /* best-effort — the counter self-heals on next load */
        });
      }}
      aria-label={`${count} new alert${count === 1 ? "" : "s"} for followed countries — mark seen`}
      title={`${count} new alert${count === 1 ? "" : "s"} for followed countries — click to mark seen`}
      className={[
        "relative hidden h-9 w-9 items-center justify-center rounded-lg sm:inline-flex",
        "border border-app bg-surface text-muted",
        "cursor-pointer transition-colors duration-200 hover:text-app",
      ].join(" ")}
    >
      <Bell size={16} strokeWidth={2.25} aria-hidden="true" />
      <span className="absolute -right-1.5 -top-1.5 inline-flex min-w-[1.1rem] items-center justify-center rounded-full bg-primary px-1 py-0.5 font-mono text-[10px] font-bold leading-none text-white tnum">
        {count > 50 ? "50+" : count}
      </span>
    </button>
  );
}

// -----------------------------------------------------------------------------
// Authenticated app shell.
// -----------------------------------------------------------------------------
function AppShell() {
  const { user, logout } = useAuth();
  const [tab, setTab] = useState<Tab>("ask");
  const [mode, setMode] = useState<"live" | "degraded" | "mock" | null>(null);

  // Role-gated nav: hide tabs the current user isn't allowed to see.
  const navItems = NAV.filter((item) => !item.show || item.show(user));

  // Fetch backend mode once on mount for the header pill.
  useEffect(() => {
    let cancelled = false;
    getHealth()
      .then((h) => {
        if (!cancelled) setMode(h.mode);
      })
      .catch(() => {
        // On failure, fall back to demo so the header still renders sensibly.
        if (!cancelled) setMode("mock");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ProfileProvider>
      <AssistantProvider>
      <div className="min-h-screen bg-app text-app">
      {/* ---- Header ---------------------------------------------------- */}
      <header className="sticky top-0 z-30 border-b border-app bg-surface/85 backdrop-blur supports-[backdrop-filter]:bg-surface/70">
        <div className="mx-auto flex h-16 max-w-7xl items-center gap-4 px-4 sm:px-6">
          {/* Brand */}
          <button
            type="button"
            onClick={() => setTab("ask")}
            className="group flex cursor-pointer items-center gap-2.5"
            aria-label="TaxLens home"
          >
            <span className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-white shadow-sm">
              <Scale size={20} strokeWidth={2.25} aria-hidden="true" />
              <ShieldCheck
                size={12}
                strokeWidth={3}
                aria-hidden="true"
                className="absolute -bottom-1 -right-1 rounded-full bg-verified p-px text-white ring-2 ring-[color:var(--surface)]"
              />
            </span>
            <span className="font-serif text-2xl font-semibold leading-none tracking-tight text-app">
              TaxLens
            </span>
          </button>

          {/* Nav */}
          <nav className="ml-2 hidden items-center gap-1 sm:flex" aria-label="Primary">
            {navItems.map((item) => {
              const active = tab === item.id;
              const Icon = item.Icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={[
                    "inline-flex items-center gap-1.5 cursor-pointer rounded-lg px-3 py-1.5 text-sm font-semibold",
                    "transition-colors duration-200",
                    active
                      ? "bg-primary/15 text-primary-2"
                      : "text-muted hover:bg-slate-500/10 hover:text-app",
                  ].join(" ")}
                >
                  {Icon && <Icon size={15} strokeWidth={2.25} aria-hidden="true" />}
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="ml-auto flex items-center gap-2 sm:gap-3">
            {/* Personalized greeting (renders nothing when profile is null). */}
            <HeaderGreeting />

            {/* Unseen follow-alerts (renders nothing at zero). */}
            <AlertBell />

            <ModePill mode={mode} className="hidden sm:inline-flex" />

            {/* User identity + role */}
            {user && (
              <div className="hidden items-center gap-2 rounded-lg border border-app bg-surface px-2.5 py-1.5 md:flex">
                <span className="max-w-[16rem] truncate font-mono text-xs text-app" title={user.email}>
                  {user.email}
                </span>
                <RoleBadge role={user.role} />
              </div>
            )}

            <ReadingLevelToggle />
            <Suspense fallback={null}>
              <AgentLauncher />
            </Suspense>
            <ThemeToggle />

            {/* Logout */}
            {user && (
              <button
                type="button"
                onClick={() => void logout()}
                aria-label="Sign out"
                title="Sign out"
                className={[
                  "inline-flex h-9 items-center gap-1.5 rounded-lg px-2.5",
                  "border border-app bg-surface text-muted",
                  "cursor-pointer transition-colors duration-200",
                  "hover:border-danger/50 hover:text-danger",
                ].join(" ")}
              >
                <LogOut size={16} strokeWidth={2.25} aria-hidden="true" />
                <span className="hidden text-sm font-semibold lg:inline">Sign out</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile nav + identity row */}
        <div className="border-t border-app sm:hidden">
          <nav
            className="flex items-center gap-1 overflow-x-auto px-4 py-2"
            aria-label="Primary mobile"
          >
            {navItems.map((item) => {
              const active = tab === item.id;
              const Icon = item.Icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  aria-current={active ? "page" : undefined}
                  className={[
                    "inline-flex shrink-0 items-center gap-1.5 cursor-pointer rounded-lg px-3 py-1.5 text-sm font-semibold",
                    "transition-colors duration-200",
                    active
                      ? "bg-primary/15 text-primary-2"
                      : "text-muted hover:bg-slate-500/10 hover:text-app",
                  ].join(" ")}
                >
                  {Icon && <Icon size={14} strokeWidth={2.25} aria-hidden="true" />}
                  {item.label}
                </button>
              );
            })}
            <div className="ml-auto shrink-0">
              <ModePill mode={mode} />
            </div>
          </nav>
          {user && (
            <div className="flex items-center gap-2 border-t border-hairline px-4 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted" title={user.email}>
                {user.email}
              </span>
              <RoleBadge role={user.role} />
            </div>
          )}
        </div>
      </header>

      {/* ---- Active page ---------------------------------------------- */}
      <main className="mx-auto max-w-7xl px-4 sm:px-6">
        <Suspense fallback={<PageFallback />}>
          {tab === "ask" && <AskPage onNavigateToSettings={() => { if (user?.role === "admin") setTab("admin"); }} />}
          {tab === "sources" && <SourcesPage />}
          {tab === "browse" && <BrowsePage />}
          {tab === "explore" && <ExplorePage />}
          {tab === "feed" && <FeedPage />}
          {tab === "compare" && <ComparePage />}
          {tab === "treaty" && <TreatyPage onNavigateToSettings={() => { if (user?.role === "admin") setTab("admin"); }} />}
          {tab === "scenario" && <ScenarioPage />}
          {tab === "structure" && <StructurePage />}
          {tab === "follows" && <FollowsPage />}
          {tab === "admin" && user?.role === "admin" && <AdminPage />}
          {tab === "dev" &&
            (user?.role === "admin" || user?.role === "dev") && <DevPage />}
        </Suspense>
      </main>

      {/* ---- Footer --------------------------------------------------- */}
      <footer className="mx-auto mt-12 max-w-7xl px-4 pb-10 sm:px-6">
        <div className="border-t border-app pt-6 text-sm text-muted">
          Grounded in your private knowledge base — not tax advice.
        </div>
      </footer>

      {/* ---- Global AI layer (persists across tabs) ------------------- */}
      <CopilotDock />
      <AssistantLauncher />

      {/* ---- Guided-trust onboarding (auto-shows on first run) -------- */}
      <Suspense fallback={null}>
        <OnboardingTour />
      </Suspense>
      </div>
      </AssistantProvider>
    </ProfileProvider>
  );
}

// -----------------------------------------------------------------------------
// Auth gate: splash → login → app.
// -----------------------------------------------------------------------------
function Gate() {
  const { user, loading } = useAuth();
  // Unauthenticated visitors land on the marketing page first; clicking "Sign in"
  // flips to the existing login flow. Auth itself is untouched.
  const [showLogin, setShowLogin] = useState(false);
  if (loading) return <Splash />;
  if (!user) {
    return showLogin ? <LoginPage /> : <LandingPage onSignIn={() => setShowLogin(true)} />;
  }
  return <AppShell />;
}

export default function App() {
  return (
    <ReadingProvider>
      <AuthProvider>
        <Gate />
      </AuthProvider>
    </ReadingProvider>
  );
}
