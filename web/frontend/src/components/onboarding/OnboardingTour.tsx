// -----------------------------------------------------------------------------
// TaxLens — Guided-trust onboarding tour (BUILD_CONTRACT_V2 §3).
//
// A friendly, SKIPPABLE, accessible, token-styled multi-step overlay that auto-
// shows on a user's first run (`useProfile().profile?.onboarded === false`). Its
// whole job is to earn the trust of an AI-skeptic ORG tax professional: greet them
// by name/role, spell out WHY every answer is grounded + cited + in their control,
// capture a lean profile so the whole app can personalise to them, and point them
// at the two power features (grounded chat + screenshot decode).
//
// Steps:
//   (1) Personalised welcome + "Why you can trust TaxLens" (trust_points).
//   (2) Quick profile form (display name, role, jurisdictions, plain/pro) → updateProfile.
//   (3) "Ask anything — every answer is grounded and cited".
//   (4) "Confused by a form or code? Upload a screenshot in the assistant".
//   (5) Finish → completeOnboarding() + refresh().
//
// Hard rules honoured: never throws (every API call is wrapped; a failure never
// blocks the user); "Skip for now" always closes without blocking; fully keyboard
// accessible (role=dialog, aria-modal, labelled, focus-trapped, Escape closes);
// token-styled only (no hard-coded colours); respects prefers-reduced-motion; no
// new dependencies (React + lucide-react + Tailwind only). We depend ONLY on the
// contracted symbols from lib/profile + lib/api — we never rebuild them.
// -----------------------------------------------------------------------------

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  ShieldCheck,
  Sparkles,
  MessageSquareText,
  Image as ImageIcon,
  ArrowRight,
  ArrowLeft,
  Check,
  X,
  Loader2,
  BadgeCheck,
  ScrollText,
  Lock,
} from "lucide-react";
import { useProfile } from "../../lib/profile";
import {
  getOnboarding,
  completeOnboarding,
  type OnboardingState,
  type TrustPoint,
  type ReadingLevel,
  type Profile,
} from "../../lib/api";

// -----------------------------------------------------------------------------
// Reopen affordance — a tiny store so a header/menu button can pop the tour back
// open even after the user has onboarded. Exported as `useOnboarding()`.
// -----------------------------------------------------------------------------

// Module-level listeners so any header affordance can force-open the tour.
const _openListeners = new Set<() => void>();

/**
 * Open-state helper for the onboarding tour.
 *   `open()`      — force the tour open (e.g. from a "Take the tour" header button)
 *                   even if the user already onboarded.
 *   `forcedOpen`  — whether an external open() is currently pending consumption.
 * The tour itself also auto-shows on first run without anyone calling this.
 */
export function useOnboarding(): { open: () => void; forcedOpen: boolean } {
  const [forcedOpen, setForcedOpen] = useState(false);

  useEffect(() => {
    const listener = () => setForcedOpen(true);
    _openListeners.add(listener);
    return () => {
      _openListeners.delete(listener);
    };
  }, []);

  const open = useCallback(() => {
    // Notify every mounted consumer (including the tour) to open.
    _openListeners.forEach((fn) => {
      try {
        fn();
      } catch {
        /* a listener throwing must never break the caller */
      }
    });
  }, []);

  return { open, forcedOpen };
}

// -----------------------------------------------------------------------------
// Common jurisdictions offered in the quick profile form (§3 step 2). ~12 of the
// jurisdictions an ORG international-tax pro most often works across. Kept as a
// small local list (the full catalog lives in api.JURISDICTIONS) so the tour has
// zero extra data dependencies.
// -----------------------------------------------------------------------------
const COMMON_JURISDICTIONS: { iso: string; name: string }[] = [
  { iso: "US", name: "United States" },
  { iso: "GB", name: "United Kingdom" },
  { iso: "IE", name: "Ireland" },
  { iso: "DE", name: "Germany" },
  { iso: "FR", name: "France" },
  { iso: "NL", name: "Netherlands" },
  { iso: "SG", name: "Singapore" },
  { iso: "AE", name: "United Arab Emirates" },
  { iso: "JP", name: "Japan" },
  { iso: "CH", name: "Switzerland" },
  { iso: "CA", name: "Canada" },
  { iso: "AU", name: "Australia" },
];

/** Honour the OS "reduce motion" preference (SSR-safe). */
function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || !window.matchMedia) return false;
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
}

/** Total number of steps in the tour. */
const STEP_COUNT = 5;

// -----------------------------------------------------------------------------
// Small presentational helpers
// -----------------------------------------------------------------------------

/** Progress dots + "Step N of M" for orientation. */
function StepDots({ current }: { current: number }) {
  return (
    <div className="flex items-center gap-2" aria-hidden="true">
      {Array.from({ length: STEP_COUNT }).map((_, i) => (
        <span
          key={i}
          className={[
            "h-1.5 rounded-full transition-all",
            i === current
              ? "w-6 bg-primary"
              : i < current
                ? "w-1.5 bg-primary/50"
                : "w-1.5 bg-[var(--border)]",
          ].join(" ")}
        />
      ))}
    </div>
  );
}

/** A trust bullet in step 1 — icon + bolded title + body. */
function TrustCard({ point, Icon }: { point: TrustPoint; Icon: typeof ShieldCheck }) {
  return (
    <li className="flex items-start gap-3 rounded-xl border border-app bg-surface px-3.5 py-3">
      <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-verified/12 text-verified ring-1 ring-inset ring-verified/25">
        <Icon size={16} strokeWidth={2.25} aria-hidden="true" />
      </span>
      <div className="min-w-0">
        <p className="font-display text-sm font-semibold text-app">{point.title}</p>
        <p className="mt-0.5 text-[13px] leading-relaxed text-muted">{point.body}</p>
      </div>
    </li>
  );
}

/** A hero panel wrapping the icon + heading + body used by the feature steps. */
function FeatureStep({
  Icon,
  eyebrow,
  title,
  children,
}: {
  Icon: typeof Sparkles;
  eyebrow: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col items-start gap-4">
      <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary-2 ring-1 ring-inset ring-primary/25">
        <Icon size={24} strokeWidth={2} aria-hidden="true" />
      </span>
      <div>
        <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-faint">
          {eyebrow}
        </p>
        <h3 className="mt-1 font-display text-xl font-semibold text-app">{title}</h3>
      </div>
      <div className="prose-tax text-muted">{children}</div>
    </div>
  );
}

// Icons cycled through the trust points (purely decorative variety).
const TRUST_ICONS = [ShieldCheck, BadgeCheck, ScrollText, Lock] as const;

// -----------------------------------------------------------------------------
// Main component
// -----------------------------------------------------------------------------

/**
 * The guided-trust onboarding tour. Auto-shows on a user's first run and can be
 * reopened via `useOnboarding().open()`. Renders NOTHING (returns null) until it
 * should show, so it's safe to mount once, unconditionally, in the authed shell.
 */
export function OnboardingTour() {
  const { profile, refresh, update } = useProfile();

  // Whether an external caller (header affordance) has forced the tour open.
  const { forcedOpen } = useOnboarding();

  // Local visibility. Auto-opens when the profile says the user hasn't onboarded;
  // stays closed once they finish or skip THIS session (we don't reopen on every
  // re-render even before the backend flag round-trips).
  const [visible, setVisible] = useState(false);
  // Set once the user finishes/skips this session so a slow backend flag update
  // doesn't cause the tour to flash back open.
  const [dismissedThisSession, setDismissedThisSession] = useState(false);

  const [step, setStep] = useState(0);

  // Onboarding payload (trust points + greeting). Fetched once when the tour first
  // becomes visible. Fully optional — the tour degrades gracefully without it.
  const [onboarding, setOnboarding] = useState<OnboardingState | null>(null);

  // Profile-form working state (step 2).
  const [displayName, setDisplayName] = useState("");
  const [roleTitle, setRoleTitle] = useState("");
  const [jurisdictions, setJurisdictions] = useState<string[]>([]);
  const [reading, setReading] = useState<ReadingLevel>("pro");
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSeeded, setProfileSeeded] = useState(false);

  const [finishing, setFinishing] = useState(false);

  const dialogRef = useRef<HTMLDivElement>(null);
  const firstFocusRef = useRef<HTMLButtonElement>(null);
  // Remembers the element focused before the dialog opened, to restore on close.
  const returnFocusRef = useRef<HTMLElement | null>(null);

  const reduceMotion = useMemo(prefersReducedMotion, []);

  // --- Auto-open logic ------------------------------------------------------
  // Show when the backend says onboarded === false (first run) OR when an
  // external affordance forced it — but never after the user dismissed it this
  // session (until a forced reopen).
  useEffect(() => {
    if (forcedOpen) {
      setDismissedThisSession(false);
      setStep(0);
      setVisible(true);
      return;
    }
    if (dismissedThisSession) return;
    if (profile && profile.onboarded === false) {
      setVisible(true);
    }
  }, [forcedOpen, profile, dismissedThisSession]);

  // Seed the profile form from the loaded profile ONCE (so we don't clobber the
  // user's in-progress edits on later profile refreshes).
  useEffect(() => {
    if (!visible || profileSeeded || !profile) return;
    setDisplayName(profile.display_name ?? "");
    setRoleTitle(profile.role_title ?? "");
    setJurisdictions(
      Array.isArray(profile.jurisdictions) ? profile.jurisdictions.slice(0, 12) : [],
    );
    setReading(profile.reading_default === "plain" ? "plain" : "pro");
    setProfileSeeded(true);
  }, [visible, profile, profileSeeded]);

  // Fetch the onboarding payload (trust points + greeting) when first shown.
  useEffect(() => {
    if (!visible || onboarding) return;
    let cancelled = false;
    (async () => {
      try {
        const data = await getOnboarding();
        if (!cancelled) setOnboarding(data);
      } catch {
        // Non-fatal: the tour still works, it just uses fallback copy.
        if (!cancelled) setOnboarding(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [visible, onboarding]);

  // --- Close helpers --------------------------------------------------------
  const close = useCallback(() => {
    setVisible(false);
    setDismissedThisSession(true);
  }, []);

  /** "Skip for now" — close immediately, never blocks, no backend write. */
  const skip = useCallback(() => {
    close();
  }, [close]);

  // --- Focus management: trap focus + restore on close ----------------------
  useEffect(() => {
    if (!visible) return;

    // Remember what had focus, then move focus into the dialog.
    returnFocusRef.current =
      (typeof document !== "undefined"
        ? (document.activeElement as HTMLElement | null)
        : null) ?? null;

    const t = window.setTimeout(() => {
      firstFocusRef.current?.focus();
    }, reduceMotion ? 0 : 40);

    return () => {
      window.clearTimeout(t);
      // Restore focus to the trigger on close (guard against detached nodes).
      const el = returnFocusRef.current;
      if (el && typeof el.focus === "function" && document.contains(el)) {
        try {
          el.focus();
        } catch {
          /* ignore */
        }
      }
    };
  }, [visible, reduceMotion]);

  // Escape closes (= skip); Tab is trapped within the dialog.
  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        skip();
        return;
      }
      if (e.key !== "Tab") return;
      const root = dialogRef.current;
      if (!root) return;
      const focusable = root.querySelectorAll<HTMLElement>(
        'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])',
      );
      if (focusable.length === 0) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey) {
        if (active === first || !root.contains(active)) {
          e.preventDefault();
          last.focus();
        }
      } else {
        if (active === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [visible, skip]);

  // --- Step navigation ------------------------------------------------------
  const next = useCallback(() => setStep((s) => Math.min(s + 1, STEP_COUNT - 1)), []);
  const back = useCallback(() => setStep((s) => Math.max(s - 1, 0)), []);

  const toggleJurisdiction = useCallback((iso: string) => {
    setJurisdictions((prev) =>
      prev.includes(iso) ? prev.filter((j) => j !== iso) : [...prev, iso],
    );
  }, []);

  /** Save the quick profile (step 2), then advance. Never blocks on failure. */
  const saveProfileAndNext = useCallback(async () => {
    if (savingProfile) return;
    setSavingProfile(true);
    const patch: Partial<Profile> = {
      display_name: displayName.trim(),
      role_title: roleTitle.trim(),
      jurisdictions,
      reading_default: reading,
    };
    try {
      // `update` (from useProfile) writes + refreshes the shared profile.
      await update(patch);
    } catch {
      // A save fault must NEVER block onboarding — we still advance. The user can
      // re-enter details later; this is a low-stakes convenience form.
    } finally {
      setSavingProfile(false);
      next();
    }
  }, [savingProfile, displayName, roleTitle, jurisdictions, reading, update, next]);

  /** Finish (step 5) → complete onboarding server-side + refresh, then close. */
  const finish = useCallback(async () => {
    if (finishing) return;
    setFinishing(true);
    try {
      // The contract's completeOnboarding() is the canonical write; refresh()
      // then re-pulls the profile so the shared `onboarded` flag flips app-wide.
      await completeOnboarding();
    } catch {
      /* never block the user from getting into the app */
    } finally {
      try {
        refresh();
      } catch {
        /* refresh is fire-and-forget (returns void) and already never throws */
      }
      setFinishing(false);
      close();
    }
  }, [finishing, refresh, close]);

  // Nothing to render until the tour should show.
  if (!visible) return null;

  // Greeting: prefer the server greeting, else a warm personalised default.
  const greeting =
    onboarding?.greeting?.trim() ||
    (profile?.display_name
      ? `Welcome, ${profile.display_name}.`
      : "Welcome to TaxLens.");

  const trustPoints: TrustPoint[] =
    onboarding?.trust_points && onboarding.trust_points.length > 0
      ? onboarding.trust_points
      : FALLBACK_TRUST_POINTS;

  const roleLine = profile?.role_title?.trim();

  const transition = reduceMotion ? "" : "transition-opacity duration-200";

  return (
    <div
      className={["fixed inset-0 z-[60] flex items-center justify-center p-4", transition].join(
        " ",
      )}
      role="dialog"
      aria-modal="true"
      aria-labelledby="onboarding-title"
      aria-describedby="onboarding-desc"
    >
      {/* Backdrop — clicking it = "skip for now" (never blocks). */}
      <div
        className="absolute inset-0 bg-black/55 backdrop-blur-sm"
        onClick={skip}
        aria-hidden="true"
      />

      {/* Panel */}
      <div
        ref={dialogRef}
        className="relative flex max-h-[88vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-app bg-app shadow-2xl"
      >
        {/* Header: brand + progress + close */}
        <div className="flex items-center justify-between gap-3 border-b border-app px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/15 text-primary-2 ring-1 ring-inset ring-primary/25">
              <Sparkles size={15} strokeWidth={2.25} aria-hidden="true" />
            </span>
            <span className="font-display text-sm font-semibold text-app">TaxLens tour</span>
          </div>
          <div className="flex items-center gap-3">
            <StepDots current={step} />
            <button
              type="button"
              onClick={skip}
              aria-label="Skip the tour for now"
              className="rounded-lg p-1.5 text-muted transition-colors hover:bg-slate-500/10 hover:text-app"
            >
              <X size={18} strokeWidth={2.25} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Body (scrolls) */}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
          {/* Step 1 — welcome + why you can trust us */}
          {step === 0 && (
            <div className="flex flex-col gap-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-faint">
                  Step 1 of {STEP_COUNT}
                </p>
                <h2
                  id="onboarding-title"
                  className="mt-1 font-display text-2xl font-semibold text-app"
                >
                  {greeting}
                </h2>
                <p id="onboarding-desc" className="mt-2 prose-tax text-muted">
                  {roleLine ? `${roleLine} — you` : "You"} work in tax, so you already know AI
                  can sound confident and be wrong. TaxLens is built the opposite way: it only
                  answers from sources you can open, and it tells you when it can't.
                </p>
              </div>

              <div>
                <p className="mb-2 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-faint">
                  <ShieldCheck size={14} strokeWidth={2.5} className="text-verified" aria-hidden="true" />
                  Why you can trust TaxLens
                </p>
                <ul className="flex flex-col gap-2">
                  {trustPoints.slice(0, 6).map((point, i) => (
                    <TrustCard
                      key={`${point.title}-${i}`}
                      point={point}
                      Icon={TRUST_ICONS[i % TRUST_ICONS.length]}
                    />
                  ))}
                </ul>
              </div>
            </div>
          )}

          {/* Step 2 — quick profile form */}
          {step === 1 && (
            <div className="flex flex-col gap-4">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-faint">
                  Step 2 of {STEP_COUNT}
                </p>
                <h2 className="mt-1 font-display text-xl font-semibold text-app">
                  Make it yours
                </h2>
                <p className="mt-1.5 text-[13px] leading-relaxed text-muted">
                  A few details so answers are framed for your work. Everything here is optional
                  and you can change it later.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-app">Display name</span>
                  <input
                    type="text"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    maxLength={80}
                    placeholder="e.g. Priya Sharma"
                    className="rounded-lg border border-app bg-surface px-3 py-2 text-sm text-app placeholder:text-faint focus:border-primary/60 focus:outline-none"
                  />
                </label>
                <label className="flex flex-col gap-1.5">
                  <span className="text-xs font-semibold text-app">Role / title</span>
                  <input
                    type="text"
                    value={roleTitle}
                    onChange={(e) => setRoleTitle(e.target.value)}
                    maxLength={120}
                    placeholder="e.g. International Tax Manager"
                    className="rounded-lg border border-app bg-surface px-3 py-2 text-sm text-app placeholder:text-faint focus:border-primary/60 focus:outline-none"
                  />
                </label>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-app">
                  Focus jurisdictions
                  <span className="ml-1 font-normal text-faint">(pick any that apply)</span>
                </p>
                <div className="flex flex-wrap gap-2">
                  {COMMON_JURISDICTIONS.map((j) => {
                    const on = jurisdictions.includes(j.iso);
                    return (
                      <button
                        key={j.iso}
                        type="button"
                        onClick={() => toggleJurisdiction(j.iso)}
                        aria-pressed={on}
                        className={[
                          "inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium",
                          "ring-1 ring-inset transition-colors",
                          on
                            ? "bg-primary/15 text-primary-2 ring-primary/40"
                            : "bg-surface text-muted ring-[var(--border)] hover:text-app",
                        ].join(" ")}
                      >
                        {on && <Check size={13} strokeWidth={2.75} aria-hidden="true" />}
                        {j.name}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="mb-1.5 text-xs font-semibold text-app">How should we explain things?</p>
                <div className="inline-flex overflow-hidden rounded-lg border border-app" role="group" aria-label="Reading level">
                  {(["plain", "pro"] as ReadingLevel[]).map((lvl) => {
                    const on = reading === lvl;
                    return (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setReading(lvl)}
                        aria-pressed={on}
                        className={[
                          "px-4 py-2 text-xs font-semibold transition-colors",
                          on ? "bg-primary text-white" : "bg-surface text-muted hover:text-app",
                        ].join(" ")}
                      >
                        {lvl === "plain" ? "Plain English" : "Professional"}
                      </button>
                    );
                  })}
                </div>
                <p className="mt-1.5 text-[11px] text-faint">
                  {reading === "plain"
                    ? "Shorter sentences, jargon spelled out."
                    : "The professional register, with the terms you already use."}
                </p>
              </div>
            </div>
          )}

          {/* Step 3 — grounded + cited chat */}
          {step === 2 && (
            <FeatureStep
              Icon={MessageSquareText}
              eyebrow={`Step 3 of ${STEP_COUNT}`}
              title="Ask anything — every answer is grounded and cited"
            >
              <p>
                Ask in plain language: a rate, a treaty corridor, how a rule works. Every figure
                comes back with clickable citations to the source it was pulled from — open them and
                check the original yourself.
              </p>
              <p>
                When two independent sources agree, TaxLens marks the fact{" "}
                <span className="font-semibold text-app">corroborated</span>. When your sources don't
                cover something, it says{" "}
                <span className="font-semibold text-app">"not in your sources"</span> instead of
                guessing. It is a research aid, not tax advice.
              </p>
            </FeatureStep>
          )}

          {/* Step 4 — screenshot decode */}
          {step === 3 && (
            <FeatureStep
              Icon={ImageIcon}
              eyebrow={`Step 4 of ${STEP_COUNT}`}
              title="Confused by a form or a code? Upload a screenshot"
            >
              <p>
                Open the assistant (the spark button, bottom-right) and drop or paste a screenshot —
                a tax form, a notice, or a reference to a code or section. TaxLens reads it, tells you
                what it is, and explains it, connecting it back to your sources where they cover it.
              </p>
              <p>
                Not sure what a field means? It will name the form and walk you through the figures —
                and stay honest when the image is unclear.
              </p>
            </FeatureStep>
          )}

          {/* Step 5 — finish */}
          {step === 4 && (
            <div className="flex flex-col items-center gap-4 py-4 text-center">
              <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-verified/12 text-verified ring-1 ring-inset ring-verified/25">
                <BadgeCheck size={28} strokeWidth={2} aria-hidden="true" />
              </span>
              <div>
                <h2 className="font-display text-2xl font-semibold text-app">You're set</h2>
                <p className="mx-auto mt-2 max-w-sm text-[14px] leading-relaxed text-muted">
                  {profile?.display_name
                    ? `Have a look around, ${profile.display_name}. `
                    : "Have a look around. "}
                  Every answer stays grounded, cited, and in your control — and the assistant is one
                  click away on every page.
                </p>
              </div>
            </div>
          )}
        </div>

        {/* Footer: nav */}
        <div className="flex items-center justify-between gap-3 border-t border-app bg-surface/60 px-5 py-3.5">
          <button
            type="button"
            onClick={skip}
            className="text-xs font-medium text-muted transition-colors hover:text-app"
          >
            Skip for now
          </button>

          <div className="flex items-center gap-2">
            {step > 0 && (
              <button
                type="button"
                onClick={back}
                className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface px-3.5 py-2 text-xs font-medium text-muted transition-colors hover:text-app"
              >
                <ArrowLeft size={14} strokeWidth={2.25} aria-hidden="true" />
                Back
              </button>
            )}

            {/* Step 1 → Next (primary, also the initial focus target) */}
            {step === 0 && (
              <button
                ref={firstFocusRef}
                type="button"
                onClick={next}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white transition-all hover:shadow-[0_0_20px_-6px_rgba(59,107,255,0.7)]"
              >
                Show me
                <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}

            {/* Step 2 → save profile + continue */}
            {step === 1 && (
              <button
                type="button"
                onClick={() => void saveProfileAndNext()}
                disabled={savingProfile}
                className={[
                  "inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-all",
                  savingProfile
                    ? "cursor-wait bg-primary/70 text-white"
                    : "bg-primary text-white hover:shadow-[0_0_20px_-6px_rgba(59,107,255,0.7)]",
                ].join(" ")}
              >
                {savingProfile ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
                )}
                {savingProfile ? "Saving…" : "Save & continue"}
              </button>
            )}

            {/* Steps 3–4 → Next */}
            {(step === 2 || step === 3) && (
              <button
                type="button"
                onClick={next}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-white transition-all hover:shadow-[0_0_20px_-6px_rgba(59,107,255,0.7)]"
              >
                Next
                <ArrowRight size={14} strokeWidth={2.5} aria-hidden="true" />
              </button>
            )}

            {/* Step 5 → finish */}
            {step === 4 && (
              <button
                type="button"
                onClick={() => void finish()}
                disabled={finishing}
                className={[
                  "inline-flex items-center gap-1.5 rounded-lg px-4 py-2 text-xs font-semibold transition-all",
                  finishing
                    ? "cursor-wait bg-verified/80 text-white"
                    : "bg-verified text-white hover:shadow-[0_0_20px_-6px_rgba(34,197,94,0.7)]",
                ].join(" ")}
              >
                {finishing ? (
                  <Loader2 size={14} className="animate-spin" aria-hidden="true" />
                ) : (
                  <Check size={14} strokeWidth={2.75} aria-hidden="true" />
                )}
                {finishing ? "Finishing…" : "Start using TaxLens"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Fallback trust points — used only if getOnboarding() fails or returns none, so
// step 1 is never empty. Mirrors the backend's profile.TRUST_POINTS intent.
// -----------------------------------------------------------------------------
const FALLBACK_TRUST_POINTS: TrustPoint[] = [
  {
    title: "Grounded, never guessed",
    body: "Answers come only from your knowledge base — no free-floating model opinions.",
  },
  {
    title: "Every figure is clickable",
    body: "Each rate or fact carries a citation you can open and verify at the source.",
  },
  {
    title: "Corroboration you can see",
    body: "Facts backed by two independent sources are marked corroborated; single-source ones are flagged.",
  },
  {
    title: "Honest about gaps",
    body: 'When your sources don\'t cover something, it says "not in your sources" instead of inventing an answer.',
  },
  {
    title: "You stay in control",
    body: "The action agent proposes; nothing runs until you approve each step. It's a research aid, not tax advice.",
  },
];
