// -----------------------------------------------------------------------------
// TaxLens per-page AI assistant — docked Copilot panel (contract §3 + V2 §1/§3).
//
// A collapsible RIGHT-side panel present on every page (rendered globally by the
// App integrator). Run-19 surface (kept intact):
//   • a header ("Assistant" + Sparkles) with a close button and a live/mock chip,
//   • a body that starts as the static page-help card (title / blurb / tips —
//     works with ZERO LLM) and, once the thread has turns, shows the message
//     thread (assistant answers use the `.prose-tax` reading treatment),
//   • a footer with a text input + Send button that calls useAssistant().ask().
//
// V2 additions (all mock-safe, token-styled, keyboard-accessible):
//   • a personalized empty-state greeting from useProfile().greeting,
//   • a prominent "Decode a screenshot" section using <ImageDropzone> that calls
//     api.assistantVision({ image, page }) and renders decoded + answer (.prose-tax)
//     + followups as clickable chips (each runs useAssistant().ask), with its own
//     mode chip; in "mock" mode it gently notes to add an NVIDIA vision key,
//   • a collapsible "Why you can trust this" panel listing trust points
//     (getOnboarding().trust_points) — written to reassure an AI-skeptic.
//
// Resilience: `help` may be null and the backend may be down — every branch
// renders harmlessly. No dangerouslySetInnerHTML; text is rendered as plain
// lines. Every href is guarded by a local isHttpUrl. Fully keyboard accessible
// (Esc closes, input autofocuses on open, focus is restored to the opener).
// Motion is CSS-driven and reduced-motion-guarded globally in index.css.
// -----------------------------------------------------------------------------

import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  Sparkles,
  X,
  SendHorizontal,
  Wifi,
  FlaskConical,
  ScanText,
  ShieldCheck,
  ChevronDown,
  Loader2,
} from "lucide-react";
import { useAssistant } from "./useAssistant";
import { ImageDropzone } from "./ImageDropzone";
import { useProfile } from "../../lib/profile";
import {
  assistantVision,
  getOnboarding,
  type VisionResult,
  type TrustPoint,
} from "../../lib/api";

const PANEL_WIDTH = "min(380px, 92vw)";

/** Local href guard (mirrors the per-page isHttpUrl): only http(s), never javascript:. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** Small live/mock chip mirroring ModePill's language, sized for the dock header. */
function ModeChip({ mode }: { mode: string | null }) {
  if (!mode) return null;
  const isLive = mode === "live";
  const isDegraded = mode === "degraded";
  const label = isLive ? "Live" : isDegraded ? "Degraded" : "Demo";
  const title = isLive
    ? "Live mode — answers synthesized by the connected model"
    : isDegraded
      ? "Model call failing — serving deterministic fallbacks"
      : "Demo mode — add an LLM key for live answers";
  const classes = isLive
    ? "bg-verified/15 text-verified ring-verified/40"
    : isDegraded
      ? "bg-danger/15 text-danger ring-danger/40"
      : "bg-accent/15 text-accent ring-accent/40";
  const Icon = isLive ? Wifi : FlaskConical;
  return (
    <span
      title={title}
      className={[
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5",
        "text-[0.65rem] font-semibold uppercase tracking-[0.06em] whitespace-nowrap",
        "ring-1",
        classes,
      ].join(" ")}
    >
      <Icon size={11} strokeWidth={2.5} aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

/** Render an assistant/user turn as plain text lines (no HTML injection). */
function MessageText({ content }: { content: string }) {
  const lines = content.split("\n");
  return (
    <>
      {lines.map((line, i) => (
        <p key={i}>{line === "" ? " " : line}</p>
      ))}
    </>
  );
}

/**
 * The "Decode a screenshot" section (V2 §1/§3). Owns its own vision state so it
 * never disturbs the Run-19 chat thread. On an image it calls api.assistantVision
 * ({ image, page }) and renders decoded + answer + clickable followup chips
 * (each runs the shared ask()). Mock-safe: the backend degrades to a friendly
 * "mock" result with guidance when no NVIDIA vision key is configured.
 */
function VisionSection({
  page,
  onFollowup,
}: {
  page: string;
  onFollowup: (text: string) => void;
}) {
  const [result, setResult] = useState<VisionResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const aliveRef = useRef(true);
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  const decode = useCallback(
    async (image: string) => {
      setFailed(false);
      setResult(null);
      setLoading(true);
      try {
        const res = await assistantVision({ image, page });
        if (!aliveRef.current) return;
        setResult(res);
      } catch {
        // The API layer degrades to a "mock" result when there's no vision key;
        // reaching here means a real network/parse fault — surface it gently.
        if (aliveRef.current) setFailed(true);
      } finally {
        if (aliveRef.current) setLoading(false);
      }
    },
    [page],
  );

  const isMock = result?.mode === "mock";

  return (
    <section
      aria-label="Decode a screenshot"
      className="rounded-xl border border-app bg-surface-2 p-3"
    >
      <div className="mb-2 flex items-center gap-2">
        <ScanText size={16} className="text-primary-2" aria-hidden="true" />
        <span className="font-display text-sm font-semibold text-app">
          Decode a screenshot
        </span>
        {result && <ModeChip mode={result.mode} />}
      </div>

      <ImageDropzone onImage={(dataUrl) => void decode(dataUrl)} />

      {loading && (
        <div
          className="mt-3 flex items-center gap-1.5 text-sm text-muted"
          role="status"
          aria-live="polite"
        >
          <Loader2 size={14} className="animate-spin text-primary-2" aria-hidden="true" />
          <span>Reading your screenshot…</span>
        </div>
      )}

      {failed && !loading && (
        <p className="mt-3 text-xs text-danger" role="status" aria-live="polite">
          Sorry — I couldn&apos;t read that just now. Please try again in a moment.
        </p>
      )}

      {result && !loading && (
        <div className="mt-3 space-y-3">
          {isMock && (
            <p className="rounded-lg border border-accent/30 bg-accent/10 px-3 py-2 text-xs text-app">
              Add an NVIDIA vision key in Settings to read images automatically.
              For now, tell me the form number or tax code you see.
            </p>
          )}

          {result.decoded && (
            <div>
              <p className="mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-faint">
                What this shows
              </p>
              <div className="prose-tax text-app">
                <MessageText content={result.decoded} />
              </div>
            </div>
          )}

          {result.answer && (
            <div>
              <p className="mb-1 text-[0.7rem] font-semibold uppercase tracking-[0.06em] text-faint">
                What it means
              </p>
              <div className="prose-tax text-app">
                <MessageText content={result.answer} />
              </div>
            </div>
          )}

          {/* Grounded citations (href-guarded). */}
          {result.citations && result.citations.length > 0 && (
            <ul className="space-y-1">
              {result.citations.map((c, i) => (
                <li key={i} className="text-xs text-muted">
                  {isHttpUrl(c.url) ? (
                    <a
                      href={c.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-primary-2 hover:underline"
                    >
                      {c.title || c.family}
                    </a>
                  ) : (
                    <span>{c.title || c.family}</span>
                  )}
                  {c.family && (
                    <span className="text-faint"> · {c.family}</span>
                  )}
                </li>
              ))}
            </ul>
          )}

          {/* Followup chips — each seeds a grounded question into the chat. */}
          {result.followups && result.followups.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {result.followups.map((f, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => onFollowup(f)}
                  className={[
                    "inline-flex items-center gap-1 rounded-full px-2.5 py-1",
                    "border border-app bg-app text-xs text-app",
                    "cursor-pointer transition-colors duration-150",
                    "hover:border-primary/60 hover:text-primary-2",
                  ].join(" ")}
                >
                  <Sparkles size={11} className="text-primary-2/70" aria-hidden="true" />
                  <span>{f}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The collapsible "Why you can trust this" panel (V2 §3). Loads trust points
 * lazily from getOnboarding(); renders nothing if none load. Fully keyboard-
 * accessible disclosure (button toggles a region).
 */
function TrustPanel() {
  const [open, setOpen] = useState(false);
  const [points, setPoints] = useState<TrustPoint[] | null>(null);
  const loadedRef = useRef(false);

  // Fetch once, the first time the panel is expanded (never throws).
  useEffect(() => {
    if (!open || loadedRef.current) return;
    loadedRef.current = true;
    let alive = true;
    void getOnboarding()
      .then((o) => {
        if (alive) setPoints(o.trust_points ?? []);
      })
      .catch(() => {
        if (alive) setPoints([]);
      });
    return () => {
      alive = false;
    };
  }, [open]);

  return (
    <section className="rounded-xl border border-app bg-surface-2">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls="trust-panel-body"
        className={[
          "flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-left",
          "cursor-pointer transition-colors duration-150 hover:text-app",
        ].join(" ")}
      >
        <ShieldCheck size={16} className="text-verified" aria-hidden="true" />
        <span className="font-display text-sm font-semibold text-app">
          Why you can trust this
        </span>
        <ChevronDown
          size={16}
          aria-hidden="true"
          className={[
            "ml-auto text-muted transition-transform duration-200 motion-reduce:transition-none",
            open ? "rotate-180" : "",
          ].join(" ")}
        />
      </button>
      {open && (
        <div id="trust-panel-body" className="px-3 pb-3">
          {points === null ? (
            <p className="text-xs text-muted">Loading…</p>
          ) : points.length === 0 ? (
            <p className="text-xs text-muted">
              Every answer is grounded in your sources, cited, and honest when
              something isn&apos;t there — never invented.
            </p>
          ) : (
            <ul className="space-y-2">
              {points.map((p, i) => (
                <li key={i} className="flex gap-2">
                  <ShieldCheck
                    size={13}
                    className="mt-0.5 shrink-0 text-verified"
                    aria-hidden="true"
                  />
                  <span className="text-xs text-muted">
                    <span className="font-semibold text-app">{p.title}</span>
                    {p.body ? ` — ${p.body}` : ""}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The docked right-side Copilot panel. Reads shared chat state from
 * `useAssistant()` and personalization from `useProfile()`; renders nothing
 * intrusive when closed (an off-canvas panel that slides in).
 */
export function CopilotDock() {
  const { open, setOpen, messages, ask, help, mode, loading, pageContext } =
    useAssistant();
  // ProfileProvider wraps the authed shell ABOVE AssistantProvider (V2 §5), so
  // the personalized greeting is always available here; empty-safe by design.
  const { greeting } = useProfile();

  const inputRef = useRef<HTMLInputElement>(null);
  const threadEndRef = useRef<HTMLDivElement>(null);
  // Remember what had focus before we opened, to restore it on close.
  const openerRef = useRef<HTMLElement | null>(null);

  // Focus the input when the dock opens; restore focus to the opener on close.
  useEffect(() => {
    if (open) {
      openerRef.current = (document.activeElement as HTMLElement) ?? null;
      // Defer so the panel is in the DOM / transitioned in before focusing.
      const id = window.setTimeout(() => inputRef.current?.focus(), 60);
      return () => window.clearTimeout(id);
    }
    // On close, hand focus back to whatever launched the dock.
    openerRef.current?.focus?.();
    return undefined;
  }, [open]);

  // Keep the newest turn in view as the thread grows.
  useEffect(() => {
    if (open) threadEndRef.current?.scrollIntoView({ block: "end" });
  }, [messages, loading, open]);

  function close() {
    setOpen(false);
  }

  // Esc closes from anywhere on the page while the dock is open. Bound on
  // `document` (rather than a key handler on the non-interactive <aside>)
  // so it fires regardless of which element inside the panel has focus.
  useEffect(() => {
    if (!open) return undefined;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, setOpen]);

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    const el = inputRef.current;
    const text = el?.value.trim() ?? "";
    if (!text || loading) return;
    if (el) el.value = "";
    void ask(text);
  }

  // A followup chip / clicked suggestion routes into the shared chat thread.
  const runFollowup = useCallback(
    (text: string) => {
      const t = text.trim();
      if (!t) return;
      void ask(t);
    },
    [ask],
  );

  const hasThread = messages.length > 0;
  const page = pageContext?.page ?? "unknown";

  return (
    <aside
      aria-label="Assistant"
      aria-hidden={!open}
      className={[
        "fixed right-0 top-0 z-40 flex h-full flex-col",
        "border-l border-app bg-surface text-app shadow-[0_0_60px_-12px_rgba(0,0,0,0.5)]",
        "transition-transform duration-300 ease-out motion-reduce:transition-none",
        open ? "translate-x-0" : "translate-x-full",
      ].join(" ")}
      style={{ width: PANEL_WIDTH }}
      // Fully remove from the tab order when closed.
      {...(!open ? { inert: "" as unknown as boolean } : {})}
    >
      {/* Header ---------------------------------------------------------- */}
      <header className="flex items-center gap-2 border-b border-app px-4 py-3">
        <Sparkles size={18} className="text-primary-2" aria-hidden="true" />
        <span className="font-display text-sm font-semibold">Assistant</span>
        <ModeChip mode={mode} />
        <button
          type="button"
          onClick={close}
          aria-label="Close assistant"
          title="Close"
          className={[
            "ml-auto inline-flex h-8 w-8 items-center justify-center rounded-lg",
            "border border-app bg-surface text-muted",
            "cursor-pointer transition-colors duration-150",
            "hover:border-primary/60 hover:text-app focus-visible:text-app",
          ].join(" ")}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </header>

      {/* Body ------------------------------------------------------------ */}
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {/* Personalized greeting (empty-safe; hidden once a thread starts). */}
        {!hasThread && greeting && (
          <p className="text-sm font-medium text-app">{greeting}</p>
        )}

        {/* V2: prominent "Decode a screenshot" section (always available). */}
        <VisionSection page={page} onFollowup={runFollowup} />

        {!hasThread ? (
          // Default state: the static page-help card (works with zero LLM).
          <div className="prose-tax text-app">
            {help ? (
              <>
                <h3 className="font-display text-base font-semibold text-app">
                  {help.title}
                </h3>
                <p className="text-muted">{help.blurb}</p>
                {help.tips.length > 0 && (
                  <ul className="mt-2 space-y-1.5">
                    {help.tips.map((tip, i) => (
                      <li key={i} className="flex gap-2 text-sm text-muted">
                        <Sparkles
                          size={14}
                          className="mt-0.5 shrink-0 text-primary-2/70"
                          aria-hidden="true"
                        />
                        <span>{tip}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            ) : (
              // help === null (loading or API down) — still useful, never breaks.
              <p className="text-muted">
                Ask a question about this page and I&apos;ll explain what it shows,
                grounded in the knowledge base.
              </p>
            )}
          </div>
        ) : (
          // Message thread.
          <div className="space-y-3">
            {messages.map((m, i) =>
              m.role === "user" ? (
                <div key={i} className="flex justify-end">
                  <div className="max-w-[85%] rounded-2xl rounded-br-sm border border-app bg-surface-2 px-3 py-2 text-sm text-app">
                    <MessageText content={m.content} />
                  </div>
                </div>
              ) : (
                <div key={i} className="flex justify-start">
                  <div className="prose-tax max-w-full rounded-2xl rounded-bl-sm border border-app bg-app-2 px-3.5 py-2.5 text-app">
                    <MessageText content={m.content} />
                  </div>
                </div>
              ),
            )}
            {loading && (
              <div
                className="flex items-center gap-1.5 px-1 text-sm text-muted"
                role="status"
                aria-live="polite"
              >
                <span className="h-2 w-2 animate-pulse rounded-full bg-primary-2" />
                <span>Thinking…</span>
              </div>
            )}
            <div ref={threadEndRef} />
          </div>
        )}

        {/* V2: collapsible trust panel (shown in the default state). */}
        {!hasThread && <TrustPanel />}
      </div>

      {/* Footer: composer ------------------------------------------------ */}
      <form
        onSubmit={onSubmit}
        className="flex items-center gap-2 border-t border-app px-3 py-3"
      >
        <label htmlFor="assistant-composer" className="sr-only">
          Ask the assistant
        </label>
        <input
          id="assistant-composer"
          ref={inputRef}
          type="text"
          autoComplete="off"
          placeholder="Ask about this page…"
          disabled={loading}
          className={[
            "min-w-0 flex-1 rounded-lg border border-app bg-app px-3 py-2 text-sm text-app",
            "placeholder:text-faint",
            "focus-visible:border-primary/60 disabled:opacity-60",
          ].join(" ")}
        />
        <button
          type="submit"
          disabled={loading}
          aria-label="Send"
          title="Send"
          className={[
            "inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg",
            "border border-app bg-surface text-primary-2",
            "cursor-pointer transition-all duration-150",
            "hover:border-primary/60 hover:shadow-[0_0_18px_-6px_rgba(59,107,255,0.6)]",
            "disabled:cursor-not-allowed disabled:opacity-50",
          ].join(" ")}
        >
          <SendHorizontal size={16} aria-hidden="true" />
        </button>
      </form>
    </aside>
  );
}
