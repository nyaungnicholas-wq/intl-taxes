import {
  ShieldCheck,
  Scale,
  BookMarked,
  Landmark,
  Radar,
  ArrowRight,
  Quote,
} from "lucide-react";

interface LandingPageProps {
  onSignIn: () => void;
}

// The four proof points shown as feature cards. Copy stays inside what the KB
// actually delivers — no invented capabilities, no invented numbers.
const FEATURES = [
  {
    Icon: ShieldCheck,
    title: "Verified citations",
    body: "Every figure is pinned to its source and locator, and marked Corroborated only when independent sources agree.",
  },
  {
    Icon: BookMarked,
    title: "916 primary & secondary pages",
    body: "A vetted knowledge base — PwC, EY, OECD, IMF, World Bank — covering 147 jurisdictions.",
  },
  {
    Icon: Landmark,
    title: "US treaty corridors",
    body: "Withholding rates for US treaty corridors, drawn directly from IRS Tax Treaty Table 1.",
  },
  {
    Icon: Radar,
    title: "Live law-change watch",
    body: "A change feed that watches the sources and flags what moved, so stale rates never pass silently.",
  },
] as const;

/**
 * Public pre-login front door — the bold-v2 language (deep canvas, Fraunces
 * headline, brand blue accents) with an honest, provenance-first pitch. No
 * router: the single "Sign in" action is delegated to the parent via onSignIn.
 */
export default function LandingPage({ onSignIn }: LandingPageProps) {
  return (
    <div className="relative min-h-screen overflow-hidden">
      {/* Faint blueprint grid backdrop (same treatment as the sign-in page). */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-[0.18]"
        style={{
          backgroundImage:
            "linear-gradient(to right, var(--hairline) 1px, transparent 1px), linear-gradient(to bottom, var(--hairline) 1px, transparent 1px)",
          backgroundSize: "44px 44px",
          maskImage:
            "radial-gradient(60rem 50rem at 50% 20%, #000 40%, transparent 85%)",
          WebkitMaskImage:
            "radial-gradient(60rem 50rem at 50% 20%, #000 40%, transparent 85%)",
        }}
      />

      <div className="relative z-10 mx-auto flex min-h-screen max-w-6xl flex-col px-5 sm:px-8">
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
          <button
            type="button"
            onClick={onSignIn}
            className="ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-app bg-surface px-3.5 py-1.5 text-sm font-semibold text-app transition-all duration-200 hover:border-primary/60 hover:text-primary-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
          >
            Sign in
          </button>
        </header>

        <main className="flex-1">
          {/* Hero */}
          <section className="animate-rise pt-10 sm:pt-16" aria-labelledby="landing-hero">
            <span className="inline-flex items-center gap-2 rounded-full border border-verified/30 bg-verified/10 px-3 py-1 text-xs font-semibold uppercase tracking-[0.14em] text-verified glow-verified-text">
              <ShieldCheck size={13} strokeWidth={2.5} aria-hidden="true" />
              Provenance-first research
            </span>

            <h1
              id="landing-hero"
              className="mt-6 max-w-3xl font-serif text-5xl font-semibold leading-[1.02] tracking-tight text-app sm:text-6xl"
            >
              Grounded international tax research
            </h1>

            <p className="mt-5 max-w-2xl text-xl text-readable text-muted">
              Cited, provenance-first answers across 147 jurisdictions — every
              number traced to the source that published it.
            </p>

            <button
              type="button"
              onClick={onSignIn}
              className="group mt-8 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-6 py-3 text-[15px] font-semibold text-white transition-all duration-200 hover:bg-primary-2 hover:shadow-[0_0_28px_-6px_rgba(59,107,255,0.7)] focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--bg)]"
            >
              Sign in
              <ArrowRight
                size={17}
                strokeWidth={2.5}
                aria-hidden="true"
                className="transition-transform duration-200 group-hover:translate-x-0.5"
              />
            </button>
          </section>

          {/* Feature cards */}
          <section
            className="animate-rise mt-14 sm:mt-20"
            style={{ animationDelay: "80ms" }}
            aria-labelledby="landing-features"
          >
            <h2
              id="landing-features"
              className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint"
            >
              What you get
            </h2>
            <ul className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {FEATURES.map(({ Icon, title, body }) => (
                <li
                  key={title}
                  className="rounded-xl border border-app bg-surface p-5 shadow-sm transition-all duration-200 hover:border-primary/50"
                >
                  <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-app bg-surface-2 text-primary-2">
                    <Icon size={18} strokeWidth={2.25} aria-hidden="true" />
                  </span>
                  <h3 className="mt-3 font-display text-base font-semibold leading-snug tracking-tight text-app">
                    {title}
                  </h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-muted">{body}</p>
                </li>
              ))}
            </ul>
          </section>

          {/* Honest trust line — the product's core promise, stated plainly. */}
          <section
            className="animate-rise mt-14 sm:mt-20"
            style={{ animationDelay: "160ms" }}
            aria-label="Our grounding promise"
          >
            <figure className="rule-verdict max-w-3xl pl-5 sm:pl-7">
              <Quote
                size={18}
                strokeWidth={2.25}
                aria-hidden="true"
                className="text-primary-2"
              />
              <blockquote className="mt-2 font-serif text-2xl font-semibold leading-snug tracking-tight text-app sm:text-[1.7rem]">
                Every answer cites its sources — or says so plainly when it
                can&rsquo;t.
              </blockquote>
              <figcaption className="mt-3 text-[15px] text-readable text-faint">
                Answers come only from the vetted knowledge base. When the data
                isn&rsquo;t there, TaxLens tells you it isn&rsquo;t covered — it
                never invents a rate.
              </figcaption>
            </figure>
          </section>
        </main>

        {/* Footer */}
        <footer className="mt-16 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-hairline py-6 text-[13px] text-faint">
          <span className="font-semibold text-muted">Not tax advice.</span>
          <span>
            TaxLens is a grounded research aid — verify positions against
            primary law before advising.
          </span>
          <button
            type="button"
            onClick={onSignIn}
            className="ml-auto inline-flex cursor-pointer items-center gap-1 font-semibold text-primary-2 transition-colors duration-200 hover:text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
          >
            Sign in
            <ArrowRight size={13} strokeWidth={2.5} aria-hidden="true" />
          </button>
        </footer>
      </div>
    </div>
  );
}
