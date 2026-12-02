import {
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type FormEvent,
} from "react";
import {
  ShieldCheck,
  Scale,
  ArrowRight,
  Loader2,
  Lock,
  AlertTriangle,
  Layers,
  Mail,
  KeyRound,
  ArrowLeft,
  FlaskConical,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { AccessDeniedError, RateLimitError, getHealth } from "../lib/api";
import LandingPage from "./LandingPage";

type Step = "email" | "code";

const CODE_LENGTH = 6;

/** Keep only digits and clamp to the expected code length. */
function sanitizeCode(raw: string): string {
  return raw.replace(/\D/g, "").slice(0, CODE_LENGTH);
}

/**
 * Full-screen, allowlist-gated TWO-STEP (2FA) sign-in — the first impression of the
 * bold v2 language: a deep near-OLED canvas, a glowing verified mark, a big
 * Fraunces headline.
 *
 * Step 1 — enter an @example.com email and request a one-time code.
 * Step 2 — enter the 6-digit code to verify and sign in.
 *
 * Access is invite-only, but to avoid account enumeration the request-code step
 * always reports "sent". In demo mode the code is surfaced inline so the flow
 * is testable without a real mailbox.
 */
export default function LoginPage() {
  const { requestCode, verifyCode, demoSignIn, guestSignIn } = useAuth();
  const [guestAvailable, setGuestAvailable] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);

  // Landing-first: an unauthenticated visitor sees the marketing page until
  // they click "Sign in" — the 2FA flow below is untouched behind that click.
  const [showLogin, setShowLogin] = useState(false);

  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");

  const [sending, setSending] = useState(false); // requesting a code
  const [verifying, setVerifying] = useState(false); // verifying a code
  const [error, setError] = useState<string | null>(null);

  // ---- ENV-GATED demo sign-in (no email/SMTP) -----------------------------
  // The backend advertises demo mode via /api/health {demo:true} when
  // TAXLENS_DEMO_PASSWORD is set. We show a subtle toggle whenever the flag is
  // on; if health is unreachable we still offer it, and the endpoint 404s
  // harmlessly when disabled — so the toggle can never bypass real 2FA.
  const [demoAvailable, setDemoAvailable] = useState(false);
  const [showDemo, setShowDemo] = useState(false);
  const [demoPassword, setDemoPassword] = useState("");
  const [demoBusy, setDemoBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    getHealth()
      .then((h) => {
        if (alive && h.demo) { setDemoAvailable(true); setShowDemo(true); }
        if (alive && h.guest) setGuestAvailable(true);
      })
      .catch(() => {
        /* health unreachable → leave the fallback toggle path available */
      });
    return () => {
      alive = false;
    };
  }, []);

  async function onGuestSignIn() {
    if (guestBusy) return;
    setGuestBusy(true);
    setError(null);
    try {
      await guestSignIn();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Guest sign-in failed. Please try again.");
    } finally {
      setGuestBusy(false);
    }
  }

  async function onDemoSignIn(e: FormEvent) {
    e.preventDefault();
    if (demoBusy) return;
    const value = email.trim();
    if (!value) {
      setError("Enter your email to use the demo password.");
      return;
    }
    if (!demoPassword) {
      setError("Enter the demo password.");
      return;
    }
    setError(null);
    setDemoBusy(true);
    try {
      await demoSignIn(value, demoPassword);
      // On success the AuthProvider flips to the app shell automatically.
    } catch (err) {
      if (err instanceof RateLimitError || err instanceof AccessDeniedError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Demo sign-in failed. Please try again.");
      }
    } finally {
      setDemoBusy(false);
    }
  }
  // True when the code is locked (too many attempts) — nudge the user to resend.
  const [locked, setLocked] = useState(false);
  // The dev-mode code, if the backend echoed one back (demo only).
  const [devCode, setDevCode] = useState<string | null>(null);

  const codeInputRef = useRef<HTMLInputElement>(null);

  // Autofocus the code field when we advance to step 2.
  useEffect(() => {
    if (step === "code") codeInputRef.current?.focus();
  }, [step]);

  // ---- Step 1: request a code ---------------------------------------------
  async function onRequestCode(e: FormEvent) {
    e.preventDefault();
    if (sending) return;

    const value = email.trim();
    if (!value) {
      setError("Enter your work email to continue.");
      return;
    }

    setError(null);
    setLocked(false);
    setDevCode(null);
    setSending(true);
    try {
      const res = await requestCode(value);
      // Anti-enumeration: the server always reports sent — advance regardless.
      setDevCode(res.dev_mode && res.dev_code ? res.dev_code : null);
      setCode("");
      setStep("code");
    } catch (err) {
      if (err instanceof RateLimitError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Couldn't send a code. Please try again.");
      }
    } finally {
      setSending(false);
    }
  }

  // ---- Step 2: verify the code --------------------------------------------
  async function onVerify(e: FormEvent) {
    e.preventDefault();
    if (verifying) return;

    const value = code.trim();
    if (value.length !== CODE_LENGTH) {
      setError(`Enter the ${CODE_LENGTH}-digit code from your email.`);
      return;
    }

    setError(null);
    setVerifying(true);
    try {
      await verifyCode(email.trim(), value);
      // On success the AuthProvider flips to the app shell automatically.
    } catch (err) {
      if (err instanceof RateLimitError) {
        // Too many attempts → locked. Prompt a fresh code.
        setLocked(true);
        setError(err.detail);
      } else if (err instanceof AccessDeniedError) {
        // Invalid / expired code.
        setError(err.detail);
        setCode("");
        codeInputRef.current?.focus();
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Verification failed. Please try again.");
      }
    } finally {
      setVerifying(false);
    }
  }

  // ---- Resend from step 2 (re-runs the request) ---------------------------
  async function onResend() {
    if (sending) return;
    setError(null);
    setLocked(false);
    setDevCode(null);
    setCode("");
    setSending(true);
    try {
      const res = await requestCode(email.trim());
      setDevCode(res.dev_mode && res.dev_code ? res.dev_code : null);
      codeInputRef.current?.focus();
    } catch (err) {
      if (err instanceof RateLimitError) {
        setError(err.detail);
      } else if (err instanceof Error) {
        setError(err.message);
      } else {
        setError("Couldn't resend the code. Please try again.");
      }
    } finally {
      setSending(false);
    }
  }

  // ---- Back to step 1 (different email) -----------------------------------
  function onUseDifferentEmail() {
    setStep("email");
    setCode("");
    setError(null);
    setLocked(false);
    setDevCode(null);
  }

  function onCodeChange(raw: string) {
    setCode(sanitizeCode(raw));
    if (error) {
      setError(null);
      setLocked(false);
    }
  }

  function onCodePaste(e: ClipboardEvent<HTMLInputElement>) {
    const pasted = sanitizeCode(e.clipboardData.getData("text"));
    if (pasted) {
      e.preventDefault();
      onCodeChange(pasted);
    }
  }

  const busy = sending || verifying;

  // All hooks above have run — safe to branch to the landing page here.
  if (!showLogin) {
    return <LandingPage onSignIn={() => setShowLogin(true)} />;
  }

  return (
    <div className="relative min-h-screen overflow-hidden bg-app text-app">
      {/* Dramatic ambient glow behind the panel */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(42rem 32rem at 72% 8%, rgba(59,107,255,0.16), transparent 60%), radial-gradient(36rem 28rem at 14% 92%, rgba(34,197,94,0.10), transparent 60%)",
        }}
      />
      {/* Faint grid texture for the terminal feel */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.18]"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--hairline) 1px, transparent 1px), linear-gradient(to bottom, var(--hairline) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage:
            "radial-gradient(60rem 50rem at 50% 30%, #000 40%, transparent 85%)",
          WebkitMaskImage:
            "radial-gradient(60rem 50rem at 50% 30%, #000 40%, transparent 85%)",
        }}
      />

      <main className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col px-5 sm:px-8">
        {/* Brand row */}
        <header className="flex items-center gap-2.5 py-7">
          <span className="relative inline-flex h-9 w-9 items-center justify-center rounded-lg bg-primary text-white">
            <Scale size={19} strokeWidth={2.25} aria-hidden="true" />
            <ShieldCheck
              size={12}
              strokeWidth={3}
              aria-hidden="true"
              className="absolute -bottom-1 -right-1 rounded-full bg-verified p-px text-white ring-2 ring-[color:var(--bg)]"
            />
          </span>
          <span className="font-serif text-xl font-semibold tracking-tight text-app">
            TaxLens
          </span>
          <span className="ml-auto inline-flex items-center gap-1.5 rounded-full border border-app bg-surface/60 px-2.5 py-1 text-xs font-semibold tracking-wide text-muted">
            <Lock size={12} strokeWidth={2.5} aria-hidden="true" />
            Private beta
          </span>
        </header>

        {/* Centerpiece */}
        <div className="grid flex-1 items-center gap-12 pb-16 lg:grid-cols-[1.05fr_0.95fr]">
          {/* Editorial hero copy */}
          <section className="animate-rise">
            <span className="inline-flex items-center gap-2 rounded-full border border-verified/30 bg-verified/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-verified glow-verified-text">
              <ShieldCheck size={13} strokeWidth={2.5} aria-hidden="true" />
              Corroborated across 2+ independent sources
            </span>

            <h1 className="mt-6 font-serif text-6xl font-semibold leading-[0.95] tracking-tight text-app sm:text-7xl">
              TaxLens
            </h1>

            <p className="mt-5 max-w-xl text-xl text-readable text-muted">
              Grounded international-tax intelligence
              <span className="mx-2 text-faint">·</span>
              <span className="text-app">Private beta</span>
            </p>

            <p className="mt-4 max-w-xl text-[17px] text-readable text-faint">
              Every answer is drawn only from a vetted knowledge base — PwC, EY,
              OECD, IMF, the World Bank — and a figure counts as{" "}
              <span className="font-semibold text-verified">Corroborated</span> when
              two independent secondary sources agree (not verified against primary
              law). No guessing. Every number shows its source.
            </p>

            <ul className="mt-7 grid max-w-xl gap-3 sm:grid-cols-2">
              {[
                { Icon: ShieldCheck, label: "Corroborated, not guessed" },
                { Icon: Layers, label: "Cited to source + locator" },
              ].map(({ Icon, label }) => (
                <li
                  key={label}
                  className="flex items-center gap-2.5 rounded-lg border border-app bg-surface/50 px-3.5 py-2.5 text-sm text-muted backdrop-blur"
                >
                  <Icon
                    size={16}
                    strokeWidth={2.25}
                    aria-hidden="true"
                    className="text-primary-2"
                  />
                  {label}
                </li>
              ))}
            </ul>
          </section>

          {/* Sign-in card (two steps) */}
          <section className="animate-rise" style={{ animationDelay: "80ms" }}>
            <div className="rounded-2xl border border-app bg-surface/80 p-7 shadow-2xl backdrop-blur-xl sm:p-8">
              {/* Step indicator */}
              <div
                className="mb-5 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-faint"
                aria-hidden="true"
              >
                <span
                  className={[
                    "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors",
                    step === "email"
                      ? "bg-primary/15 text-primary-2"
                      : "text-verified",
                  ].join(" ")}
                >
                  <Mail size={12} strokeWidth={2.5} />
                  Email
                </span>
                <span className="h-px w-5 bg-[color:var(--hairline)]" />
                <span
                  className={[
                    "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 transition-colors",
                    step === "code"
                      ? "bg-primary/15 text-primary-2"
                      : "text-faint",
                  ].join(" ")}
                >
                  <KeyRound size={12} strokeWidth={2.5} />
                  Code
                </span>
              </div>

              {/* ---------------------------------------------------------- */}
              {/* STEP 1 — EMAIL                                             */}
              {/* ---------------------------------------------------------- */}
              {step === "email" && (
                <div className="animate-fade">
                  <div className="mb-6">
                    <h2 className="font-serif text-2xl font-semibold tracking-tight text-app">
                      Sign in
                    </h2>
                    <p className="mt-1.5 text-[15px] text-readable text-muted">
                      {demoAvailable
                        ? "Access is by invitation. Enter your email and password to sign in."
                        : "Access is by invitation. Enter your work email and we'll send a one-time verification code."}
                    </p>
                  </div>

                  {!demoAvailable && (<>
                  <form onSubmit={onRequestCode} noValidate>
                    <label
                      htmlFor="login-email"
                      className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
                    >
                      Work email
                    </label>
                    <input
                      id="login-email"
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      // eslint-disable-next-line jsx-a11y/no-autofocus -- sole field on the login screen; focus must land here so the flow is keyboard-first
                      autoFocus
                      spellCheck={false}
                      placeholder="you@example.com"
                      value={email}
                      onChange={(e) => {
                        setEmail(e.target.value);
                        if (error) setError(null);
                      }}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? "login-error" : undefined}
                      disabled={sending}
                      className={[
                        "w-full rounded-xl border bg-app px-4 py-3 font-mono text-[15px] text-app",
                        "placeholder:text-faint",
                        "transition-colors duration-200",
                        "focus:outline-none focus:ring-2 focus:ring-primary-2 focus:border-primary-2",
                        error ? "border-danger/60" : "border-app",
                        sending ? "opacity-60" : "",
                      ].join(" ")}
                    />

                    {error && (
                      <ErrorNote id="login-error">{error}</ErrorNote>
                    )}

                    <button
                      type="submit"
                      disabled={sending}
                      className={ctaClasses(sending)}
                    >
                      {sending ? (
                        <>
                          <Loader2
                            size={17}
                            strokeWidth={2.5}
                            aria-hidden="true"
                            className="animate-spin"
                          />
                          Sending code…
                        </>
                      ) : (
                        <>
                          Send code
                          <ArrowRight
                            size={17}
                            strokeWidth={2.5}
                            aria-hidden="true"
                            className="transition-transform duration-200 group-hover:translate-x-0.5"
                          />
                        </>
                      )}
                    </button>
                  </form>

                  <div className="mt-6 flex items-start gap-2 border-t border-hairline pt-5 text-xs text-readable text-faint">
                    <Lock
                      size={13}
                      strokeWidth={2.25}
                      aria-hidden="true"
                      className="mt-0.5 shrink-0"
                    />
                    <span>
                      If your email isn&apos;t on the company access list, the code
                      won&apos;t work — ask an admin to add you.
                    </span>
                  </div>
                  </>)}

                  {/* ENV-GATED demo sign-in — no email/SMTP needed. Shown when the
                      backend advertises demo mode, or as a subtle fallback toggle
                      (which only works when the server has it enabled). */}
                  {guestAvailable && (
                    <div className="mt-4">
                      <button
                        type="button"
                        onClick={onGuestSignIn}
                        disabled={guestBusy}
                        className="w-full rounded-lg border border-primary/50 bg-primary/10 px-4 py-2.5 text-sm font-semibold text-primary-2 transition-colors duration-200 hover:bg-primary/20 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]"
                      >
                        {guestBusy ? "Starting guest session…" : "Try it as a guest"}
                      </button>
                      <p className="mt-1.5 text-center text-[11px] text-faint">No account needed. Ask questions for up to 4 hours.</p>
                    </div>
                  )}
                  <div className="mt-4">
                    {!demoAvailable && (
                    <button
                      type="button"
                      onClick={() => {
                        setShowDemo((v) => !v);
                        if (error) setError(null);
                      }}
                      aria-expanded={showDemo}
                      aria-controls="demo-signin"
                      className="inline-flex items-center gap-1.5 text-xs font-medium text-faint transition-colors duration-200 hover:text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)] rounded"
                    >
                      <FlaskConical size={13} strokeWidth={2.25} aria-hidden="true" />
                      {demoAvailable ? "Use a demo password" : "Have a demo password?"}
                    </button>
                    )}

                    {showDemo && (
                      <form
                        id="demo-signin"
                        onSubmit={onDemoSignIn}
                        noValidate
                        className="mt-3 animate-fade rounded-xl border border-app bg-app/40 p-4"
                      >
                        <label
                          htmlFor="demo-email"
                          className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
                        >
                          Email
                        </label>
                        <input
                          id="demo-email"
                          type="email"
                          inputMode="email"
                          autoComplete="email"
                          spellCheck={false}
                          placeholder="you@example.com"
                          value={email}
                          onChange={(e) => { setEmail(e.target.value); if (error) setError(null); }}
                          disabled={demoBusy}
                          className={[
                            "mb-3 w-full rounded-xl border border-app bg-app px-4 py-3 font-mono text-[15px] text-app",
                            "placeholder:text-faint transition-colors duration-200",
                            "focus:outline-none focus:ring-2 focus:ring-primary-2 focus:border-primary-2",
                            demoBusy ? "opacity-60" : "",
                          ].join(" ")}
                        />
                        <label
                          htmlFor="demo-password"
                          className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
                        >
                          Password
                        </label>
                        <input
                          id="demo-password"
                          type="password"
                          autoComplete="current-password"
                          spellCheck={false}
                          placeholder="Enter your password"
                          value={demoPassword}
                          onChange={(e) => {
                            setDemoPassword(e.target.value);
                            if (error) setError(null);
                          }}
                          disabled={demoBusy}
                          className={[
                            "w-full rounded-xl border bg-app px-4 py-3 font-mono text-[15px] text-app",
                            "placeholder:text-faint transition-colors duration-200",
                            "focus:outline-none focus:ring-2 focus:ring-primary-2 focus:border-primary-2",
                            "border-app",
                            demoBusy ? "opacity-60" : "",
                          ].join(" ")}
                        />
                        {error && <ErrorNote id="login-error">{error}</ErrorNote>}
                        <button
                          type="submit"
                          disabled={demoBusy}
                          className={ctaClasses(demoBusy)}
                        >
                          {demoBusy ? (
                            <>
                              <Loader2
                                size={17}
                                strokeWidth={2.5}
                                aria-hidden="true"
                                className="animate-spin"
                              />
                              Signing in…
                            </>
                          ) : (
                            <>
                              <ShieldCheck size={17} strokeWidth={2.5} aria-hidden="true" />
                              Sign in
                            </>
                          )}
                        </button>
                      </form>
                    )}
                  </div>
                </div>
              )}

              {/* ---------------------------------------------------------- */}
              {/* STEP 2 — CODE                                             */}
              {/* ---------------------------------------------------------- */}
              {step === "code" && (
                <div className="animate-fade">
                  <div className="mb-6">
                    <h2 className="font-serif text-2xl font-semibold tracking-tight text-app">
                      Enter your code
                    </h2>
                    <p className="mt-1.5 text-[15px] text-readable text-muted">
                      We sent a {CODE_LENGTH}-digit code to{" "}
                      <span className="break-all font-medium text-app">
                        {email.trim()}
                      </span>
                      . Enter it below to finish signing in.
                    </p>
                  </div>

                  {/* Demo-mode notice — surfaces the code so the flow is testable. */}
                  {devCode && (
                    <p
                      role="status"
                      className="mb-4 flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-sm leading-snug text-primary-2"
                    >
                      <FlaskConical
                        size={16}
                        strokeWidth={2.25}
                        aria-hidden="true"
                        className="mt-0.5 shrink-0"
                      />
                      <span>
                        Demo mode — your code is{" "}
                        <span className="font-mono font-semibold tracking-[0.18em] text-app">
                          {devCode}
                        </span>
                      </span>
                    </p>
                  )}

                  <form onSubmit={onVerify} noValidate>
                    <label
                      htmlFor="login-code"
                      className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
                    >
                      Verification code
                    </label>
                    <input
                      id="login-code"
                      ref={codeInputRef}
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="[0-9]*"
                      spellCheck={false}
                      maxLength={CODE_LENGTH}
                      placeholder="000000"
                      value={code}
                      onChange={(e) => onCodeChange(e.target.value)}
                      onPaste={onCodePaste}
                      aria-invalid={error ? true : undefined}
                      aria-describedby={error ? "login-error" : undefined}
                      disabled={verifying}
                      className={[
                        "w-full rounded-xl border bg-app px-4 py-3.5 text-center font-mono",
                        "text-3xl font-semibold tabular-nums tracking-[0.4em] text-app tnum",
                        "placeholder:text-faint placeholder:tracking-[0.4em]",
                        "transition-colors duration-200",
                        "focus:outline-none focus:ring-2 focus:ring-primary-2 focus:border-primary-2",
                        error ? "border-danger/60" : "border-app",
                        verifying ? "opacity-60" : "",
                      ].join(" ")}
                    />

                    {error && (
                      <ErrorNote id="login-error">{error}</ErrorNote>
                    )}

                    <button
                      type="submit"
                      disabled={verifying || code.length !== CODE_LENGTH}
                      className={ctaClasses(
                        verifying,
                        code.length !== CODE_LENGTH,
                      )}
                    >
                      {verifying ? (
                        <>
                          <Loader2
                            size={17}
                            strokeWidth={2.5}
                            aria-hidden="true"
                            className="animate-spin"
                          />
                          Verifying…
                        </>
                      ) : (
                        <>
                          <ShieldCheck
                            size={17}
                            strokeWidth={2.5}
                            aria-hidden="true"
                          />
                          Verify &amp; sign in
                        </>
                      )}
                    </button>
                  </form>

                  {/* Secondary actions: resend + change email */}
                  <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-3 border-t border-hairline pt-5 text-sm">
                    <button
                      type="button"
                      onClick={() => void onResend()}
                      disabled={busy}
                      className={[
                        "inline-flex items-center gap-1.5 font-semibold text-primary-2",
                        "transition-colors duration-200 hover:text-primary",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)] rounded",
                        busy
                          ? "cursor-not-allowed opacity-60"
                          : "cursor-pointer",
                        locked ? "animate-pulse" : "",
                      ].join(" ")}
                    >
                      {sending ? (
                        <Loader2
                          size={14}
                          strokeWidth={2.5}
                          aria-hidden="true"
                          className="animate-spin"
                        />
                      ) : (
                        <Mail size={14} strokeWidth={2.5} aria-hidden="true" />
                      )}
                      Resend code
                    </button>

                    <button
                      type="button"
                      onClick={onUseDifferentEmail}
                      disabled={busy}
                      className={[
                        "inline-flex items-center gap-1.5 font-medium text-muted",
                        "transition-colors duration-200 hover:text-app",
                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)] rounded",
                        busy
                          ? "cursor-not-allowed opacity-60"
                          : "cursor-pointer",
                      ].join(" ")}
                    >
                      <ArrowLeft
                        size={14}
                        strokeWidth={2.5}
                        aria-hidden="true"
                      />
                      Use a different email
                    </button>
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>

        <footer className="border-t border-hairline py-6 text-sm text-faint">
          Grounded in a private knowledge base — not tax advice.
        </footer>
      </main>
    </div>
  );
}

// -----------------------------------------------------------------------------
// Small local helpers
// -----------------------------------------------------------------------------

/** Shared primary-CTA styling so both steps' buttons match exactly. */
function ctaClasses(busy: boolean, disabled = false): string {
  const inactive = busy || disabled;
  return [
    "group mt-5 flex w-full items-center justify-center gap-2 rounded-xl",
    "bg-primary px-4 py-3 text-[15px] font-semibold text-white",
    "transition-all duration-200",
    "hover:bg-primary-2 hover:shadow-[0_0_28px_-6px_rgba(59,107,255,0.7)]",
    "focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
    "disabled:hover:bg-primary disabled:hover:shadow-none",
    busy ? "cursor-wait opacity-80" : "",
    disabled && !busy ? "cursor-not-allowed opacity-60" : "",
    !inactive ? "cursor-pointer" : "",
  ].join(" ");
}

/** The precise, non-blaming error treatment shared by both steps. */
function ErrorNote({ id, children }: { id: string; children: React.ReactNode }) {
  return (
    <p
      id={id}
      role="alert"
      className="mt-3 flex items-start gap-2 rounded-lg border border-danger/30 bg-danger/10 px-3 py-2.5 text-sm leading-snug text-danger"
    >
      <AlertTriangle
        size={16}
        strokeWidth={2.25}
        aria-hidden="true"
        className="mt-0.5 shrink-0"
      />
      <span>{children}</span>
    </p>
  );
}
