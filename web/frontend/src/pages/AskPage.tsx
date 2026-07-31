import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Search,
  Loader2,
  ShieldCheck,
  ShieldAlert,
  SearchX,
  ChevronDown,
  ExternalLink,
  BarChart3,
  Quote,
  Sparkles,
  FlaskConical,
  AlertCircle,
  AlertTriangle,
  GraduationCap,
  BookOpen,
  Plus,
  MessageSquare,
  Trash2,
  Pencil,
  Check,
  X,
  History,
  ArrowUp,
  Calculator,
  FileText,
  Landmark,
  Sparkle,
  KeyRound,
} from "lucide-react";
import {
  ask,
  explain,
  listConversations,
  getConversation,
  deleteConversation,
  renameConversation,
  getKeys,
  type AskResponse,
  type Claim,
  type ConversationSummary,
  type ChatMessage,
  type WorkedExample,
  type FormRule,
  type Memo,
  type MemoSection,
  type MemoSectionKind,
  type MemoConfidence,
} from "../lib/api";
import Card from "../components/Card";
import SourceChip from "../components/SourceChip";
import StatusBadge from "../components/StatusBadge";
import GlossaryText from "../components/GlossaryText";
import MemoView from "../components/MemoView";
import MemoExportButton from "../components/MemoExport";
import { renderAnswer } from "./ask/renderAnswer";
import { usePageAssistant } from "../components/assistant/useAssistant";
import { InlineExplain } from "../components/assistant/InlineExplain";

// The 8 allowed memo section kinds (CONTRACT). Sections with any other kind are
// dropped; confidence values outside high|medium|low are coerced to "low".
const MEMO_KINDS = new Set<MemoSectionKind>([
  "facts",
  "applicable_law",
  "treaty_analysis",
  "exceptions",
  "risks",
  "alternatives",
  "recommendation",
  "sources",
]);

function coerceConfidence(c: unknown): MemoConfidence {
  return c === "high" || c === "medium" || c === "low" ? c : "low";
}

/**
 * Sanitize a raw memo into a renderable one (or null to trigger the flat-answer
 * fallback). Mirrors the backend's discipline defensively: drop unknown kinds,
 * drop empty-bodied sections, coerce bad confidence. Returns null when nothing
 * usable survives — exactly the cases where the UI must fall back to `answer`.
 */
function sanitizeMemo(memo: Memo | null | undefined): Memo | null {
  if (!memo || typeof memo.summary !== "string" || !memo.summary.trim()) return null;
  if (!Array.isArray(memo.sections)) return null;

  const sections: MemoSection[] = memo.sections
    .filter(
      (s): s is MemoSection =>
        !!s && MEMO_KINDS.has(s.kind) && typeof s.body === "string" && s.body.trim().length > 0,
    )
    .map((s) => ({
      kind: s.kind,
      heading:
        typeof s.heading === "string" && s.heading.trim()
          ? s.heading
          : s.kind.replace(/_/g, " "),
      body: s.body,
      confidence: coerceConfidence(s.confidence),
      source_families: Array.isArray(s.source_families) ? s.source_families : [],
    }));

  if (sections.length === 0) return null;

  return {
    summary: memo.summary,
    confidence_overall: coerceConfidence(memo.confidence_overall),
    sections,
  };
}

// Example questions shown on the empty (new-chat) state.
const EXAMPLES: string[] = [
  "Corporate tax rate in Ireland?",
  "What is a permanent establishment?",
  "VAT rate in Germany",
  "Withholding tax on dividends in the Netherlands",
];

// Per-assistant-turn "Explain how this works" state (ephemeral — not persisted).
interface ExplainCell {
  pending: boolean;
  error: string | null;
  result: AskResponse | null;
}

/** Compact relative timestamp for the conversation list. */
function relTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  const diff = Date.now() - ms;
  const min = Math.round(diff / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min}m`;
  const hr = Math.round(min / 60);
  if (hr < 24) return `${hr}h`;
  const d = Math.round(hr / 24);
  if (d < 7) return `${d}d`;
  return new Date(ms).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

// ===========================================================================
// Page — chat shell: conversation sidebar + threaded messages + composer.
// ===========================================================================

export default function AskPage({
  onNavigateToSettings,
}: {
  /** Navigate to the Settings page (wired from App's nav). Optional. */
  onNavigateToSettings?: () => void;
}) {
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loadingThread, setLoadingThread] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  // Whether the user has an active LLM provider — controls whether the
  // "add your key" banner shows on mock-mode answers. Fetched once on mount.
  const [hasActiveProvider, setHasActiveProvider] = useState<boolean | null>(null);
  // Per-turn dismissal of the banner (by assistant message id).
  const [dismissedKeyBanner, setDismissedKeyBanner] = useState<Set<number>>(new Set());

  const [input, setInput] = useState("");
  const [pending, setPending] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<string | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);

  const [explainState, setExplainState] = useState<Record<number, ExplainCell>>({});
  const [sidebarOpen, setSidebarOpen] = useState(false); // mobile drawer

  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);

  const refreshConversations = useCallback(async () => {
    try {
      setConversations(await listConversations());
    } catch {
      /* sidebar is non-critical; ignore transient list errors */
    }
  }, []);

  // Load the conversation list once on mount.
  useEffect(() => {
    void refreshConversations();
  }, [refreshConversations]);

  // Check once whether the user has an active LLM provider (for the key banner).
  useEffect(() => {
    let cancelled = false;
    getKeys()
      .then((r) => {
        if (!cancelled) setHasActiveProvider(r.active !== null);
      })
      .catch(() => {
        // Non-critical: if this fails, treat as "has a provider" so we never
        // nag with a banner we're unsure about.
        if (!cancelled) setHasActiveProvider(true);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Keep the latest turn in view as the thread grows.
  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, pending, pendingQuestion, sendError]);

  const newChat = useCallback(() => {
    setActiveId(null);
    setMessages([]);
    setPendingQuestion(null);
    setSendError(null);
    setThreadError(null);
    setExplainState({});
    setSidebarOpen(false);
    setInput("");
    setTimeout(() => inputRef.current?.focus(), 0);
  }, []);

  const openConversation = useCallback(
    async (id: number) => {
      if (id === activeId && messages.length > 0) {
        setSidebarOpen(false);
        return;
      }
      setActiveId(id);
      setSidebarOpen(false);
      setPendingQuestion(null);
      setSendError(null);
      setThreadError(null);
      setExplainState({});
      setLoadingThread(true);
      try {
        const conv = await getConversation(id);
        setMessages(conv.messages);
      } catch (err) {
        setMessages([]);
        setThreadError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoadingThread(false);
      }
    },
    [activeId, messages.length],
  );

  // Send a question — starts a new thread (activeId === null) or continues one.
  const runSend = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q || pending) return;
      setPending(true);
      setPendingQuestion(q);
      setSendError(null);
      setInput("");
      try {
        const res = await ask(q, activeId ?? undefined);
        const id = res.conversation_id;
        if (id == null) throw new Error("Server did not return a conversation id.");
        // Reload the authoritative thread so the saved view matches exactly.
        const conv = await getConversation(id);
        setActiveId(id);
        setMessages(conv.messages);
        setPendingQuestion(null);
        // The just-fetched `conv` is itself a ConversationSummary superset — fold
        // it into the sidebar locally (upsert + move-to-top by updated_at) instead
        // of firing a redundant listConversations round-trip after every question.
        setConversations((prev) => {
          const summary: ConversationSummary = {
            id: conv.id,
            title: conv.title,
            created_at: conv.created_at,
            updated_at: conv.updated_at,
          };
          return [summary, ...prev.filter((c) => c.id !== summary.id)];
        });
      } catch (err) {
        setSendError(err instanceof Error ? err.message : String(err));
      } finally {
        setPending(false);
      }
    },
    [activeId, pending],
  );

  const onComposerSubmit = useCallback(
    (e: React.FormEvent) => {
      e.preventDefault();
      void runSend(input);
    },
    [input, runSend],
  );

  const onComposerKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        void runSend(input);
      }
    },
    [input, runSend],
  );

  const onDelete = useCallback(
    async (id: number) => {
      if (!window.confirm("Delete this conversation? This can't be undone.")) return;
      try {
        await deleteConversation(id);
        if (id === activeId) newChat();
        await refreshConversations();
      } catch (err) {
        window.alert(err instanceof Error ? err.message : String(err));
      }
    },
    [activeId, newChat, refreshConversations],
  );

  const onRename = useCallback(
    async (id: number, title: string) => {
      const t = title.trim();
      if (!t) return;
      try {
        await renameConversation(id, t);
        await refreshConversations();
      } catch {
        /* ignore — list refresh will reflect server truth on next change */
      }
    },
    [refreshConversations],
  );

  const runExplain = useCallback(async (msgId: number, question: string) => {
    setExplainState((s) => ({ ...s, [msgId]: { pending: true, error: null, result: null } }));
    try {
      const res = await explain(question);
      setExplainState((s) => ({ ...s, [msgId]: { pending: false, error: null, result: res } }));
    } catch (err) {
      setExplainState((s) => ({
        ...s,
        [msgId]: { pending: false, error: err instanceof Error ? err.message : String(err), result: null },
      }));
    }
  }, []);

  const isEmpty = messages.length === 0 && !pending && pendingQuestion === null && !loadingThread;
  const canSend = input.trim().length > 0 && !pending;

  // ---- Register what's on screen with the per-page AI assistant (contract §8).
  // The dock / inline-explain read this to answer "what am I looking at?" and to
  // ground term lookups. Guard every field against the empty / in-flight states so
  // a fresh thread (no messages yet) still registers a useful, non-crashing context.
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");
  const lastQuestion =
    pendingQuestion ??
    [...messages].reverse().find((m) => m.role === "user")?.content ??
    null;
  const lastResult = lastAssistant?.response ?? null;
  const corr = lastResult?.corroboration;
  const verdict = lastResult
    ? lastResult.not_found
      ? "no_match"
      : corr && corr.verified_claims > 0
        ? corr.primary_backed
          ? "verified"
          : "corroborated"
        : corr && corr.total_claims > 0
          ? "single_source"
          : "unconfirmed"
    : null;

  const assistantSummary = pending
    ? lastQuestion
      ? `Answering the tax question "${lastQuestion}"…`
      : "Answering a tax question…"
    : lastQuestion
      ? `Latest question: "${lastQuestion}". ${
          verdict === "verified"
            ? `${corr?.verified_claims}/${corr?.total_claims} figures verified against primary authority.`
            : verdict === "corroborated"
              ? `${corr?.verified_claims}/${corr?.total_claims} figures corroborated across independent secondary sources.`
              : verdict === "single_source"
                ? "Found in your sources but not yet independently corroborated."
                : verdict === "no_match"
                  ? "No corroborated figures were found for this question."
                  : "Grounded answer from your private knowledge base."
        }`
      : "No question asked yet — a grounded, 2-source-corroborated tax Q&A chat.";

  usePageAssistant({
    page: "ask",
    title: "Ask — grounded tax Q&A",
    summary: assistantSummary,
    data: {
      conversationId: activeId,
      messageCount: messages.length,
      pending,
      question: lastQuestion,
      verdict,
      mode: lastResult?.mode ?? null,
      degraded: lastResult?.degraded ?? false,
      country: lastResult?.country ?? null,
      verifiedClaims: corr?.verified_claims ?? null,
      totalClaims: corr?.total_claims ?? null,
      familiesUsed: corr?.families_used ?? [],
    },
  });

  const sidebar = (
    <ConversationList
      conversations={conversations}
      activeId={activeId}
      onNew={newChat}
      onOpen={openConversation}
      onDelete={onDelete}
      onRename={onRename}
    />
  );

  return (
    <div className="flex gap-6 py-6">
      {/* ---- Sidebar (desktop) -------------------------------------------- */}
      <aside className="hidden w-72 shrink-0 lg:block">
        <div className="sticky top-[5.5rem] max-h-[calc(100dvh-7rem)]">{sidebar}</div>
      </aside>

      {/* ---- Sidebar (mobile drawer) -------------------------------------- */}
      {sidebarOpen && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div
            className="absolute inset-0 bg-black/50 backdrop-blur-sm"
            onClick={() => setSidebarOpen(false)}
            aria-hidden="true"
          />
          <div className="absolute left-0 top-0 h-full w-[18rem] max-w-[85%] border-r border-app bg-app p-3 shadow-2xl">
            <div className="mb-2 flex items-center justify-between">
              <span className="font-display text-sm font-semibold text-app">Your conversations</span>
              <button
                type="button"
                onClick={() => setSidebarOpen(false)}
                aria-label="Close"
                className="rounded-lg p-1.5 text-muted hover:bg-slate-500/10 hover:text-app"
              >
                <X size={18} strokeWidth={2.25} aria-hidden="true" />
              </button>
            </div>
            {sidebar}
          </div>
        </div>
      )}

      {/* ---- Main column -------------------------------------------------- */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Slim top bar — mobile history toggle + thread title */}
        <div className="mb-4 flex items-center gap-2 lg:hidden">
          <button
            type="button"
            onClick={() => setSidebarOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5 text-sm font-semibold text-app hover:border-primary/60"
          >
            <History size={15} strokeWidth={2.25} aria-hidden="true" />
            History
          </button>
          <button
            type="button"
            onClick={newChat}
            className="inline-flex items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5 text-sm font-semibold text-app hover:border-primary/60"
          >
            <Plus size={15} strokeWidth={2.25} aria-hidden="true" />
            New
          </button>
        </div>

        {/* Thread / hero */}
        <div className="flex-1">
          {threadError ? (
            <ErrorPanel message={threadError} onRetry={() => activeId && void openConversation(activeId)} />
          ) : isEmpty ? (
            <Hero onExample={(q) => void runSend(q)} disabled={pending} />
          ) : loadingThread ? (
            <LoadingPanel label="Loading conversation…" />
          ) : (
            <div className="mx-auto max-w-4xl space-y-10">
              {messages.map((m, i) =>
                m.role === "user" ? (
                  <UserBubble key={m.id} text={m.content} />
                ) : (
                  <AssistantTurn
                    key={m.id}
                    message={m}
                    question={messages[i - 1]?.content ?? m.response?.query ?? ""}
                    explainCell={explainState[m.id]}
                    onExplain={runExplain}
                    showKeyBanner={
                      hasActiveProvider === false &&
                      m.response?.mode === "mock" &&
                      !dismissedKeyBanner.has(m.id)
                    }
                    onDismissKeyBanner={() =>
                      setDismissedKeyBanner((s) => new Set(s).add(m.id))
                    }
                    onNavigateToSettings={onNavigateToSettings}
                  />
                ),
              )}

              {/* In-flight / errored turn */}
              {pendingQuestion !== null && (
                <>
                  <UserBubble text={pendingQuestion} />
                  {pending ? (
                    <LoadingPanel label="Corroborating your sources…" />
                  ) : sendError ? (
                    <ErrorPanel message={sendError} onRetry={() => void runSend(pendingQuestion)} />
                  ) : null}
                </>
              )}
              <div ref={bottomRef} />
            </div>
          )}
        </div>

        {/* Composer — sticky to the bottom of the viewport */}
        <div className="sticky bottom-0 z-10 mt-6 bg-gradient-to-t from-app via-app to-transparent pb-2 pt-3">
          <form onSubmit={onComposerSubmit} className="mx-auto max-w-4xl">
            <div className="group relative rounded-2xl border border-app bg-surface shadow-lg transition-all duration-200 focus-within:border-primary focus-within:shadow-[0_0_0_1px_var(--primary),0_18px_50px_-20px_rgba(59,107,255,0.5)]">
              <Search
                size={18}
                strokeWidth={2}
                aria-hidden="true"
                className="pointer-events-none absolute left-4 top-4 text-muted transition-colors duration-200 group-focus-within:text-primary-2"
              />
              <textarea
                ref={inputRef}
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onKeyDown={onComposerKeyDown}
                rows={1}
                placeholder={
                  messages.length > 0 || pendingQuestion
                    ? "Ask a follow-up…"
                    : "Ask a tax question…"
                }
                aria-label="Tax question"
                className="block max-h-40 w-full resize-none rounded-2xl bg-transparent py-3.5 pl-11 pr-14 text-[15px] text-app placeholder:text-muted/70 focus:outline-none"
              />
              <button
                type="submit"
                disabled={!canSend}
                aria-label="Send"
                className="absolute bottom-2.5 right-2.5 inline-flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 disabled:cursor-not-allowed disabled:opacity-40 disabled:shadow-none"
              >
                {pending ? (
                  <Loader2 size={17} strokeWidth={2.5} className="animate-spin" aria-hidden="true" />
                ) : (
                  <ArrowUp size={18} strokeWidth={2.75} aria-hidden="true" />
                )}
              </button>
            </div>
            <p className="mt-2 text-center text-[11px] text-faint">
              Grounded in your private knowledge base · 2-source corroborated · not tax advice
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// Sidebar — conversation list
// ===========================================================================

function ConversationList({
  conversations,
  activeId,
  onNew,
  onOpen,
  onDelete,
  onRename,
}: {
  conversations: ConversationSummary[];
  activeId: number | null;
  onNew: () => void;
  onOpen: (id: number) => void;
  onDelete: (id: number) => void;
  onRename: (id: number, title: string) => void;
}) {
  const [renamingId, setRenamingId] = useState<number | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const startRename = (c: ConversationSummary) => {
    setRenamingId(c.id);
    setRenameValue(c.title);
  };
  const commitRename = () => {
    if (renamingId != null) onRename(renamingId, renameValue);
    setRenamingId(null);
  };

  return (
    <div className="flex h-full flex-col">
      <button
        type="button"
        onClick={onNew}
        className="mb-3 inline-flex w-full cursor-pointer items-center justify-center gap-2 rounded-xl border border-primary/50 bg-primary/[0.08] px-3 py-2.5 text-sm font-semibold text-primary-2 transition-all duration-200 hover:border-primary hover:bg-primary/[0.14] hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
      >
        <Plus size={16} strokeWidth={2.5} aria-hidden="true" />
        New conversation
      </button>

      <div className="mb-2 px-1 font-mono text-[10px] font-bold uppercase tracking-[0.16em] text-faint">
        History
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pr-1">
        {conversations.length === 0 ? (
          <p className="px-2 py-6 text-center text-xs text-muted">
            No conversations yet. Ask a question to start one.
          </p>
        ) : (
          <ul className="space-y-1">
            {conversations.map((c) => {
              const active = c.id === activeId;
              const renaming = renamingId === c.id;
              return (
                <li key={c.id}>
                  {renaming ? (
                    <div className="flex items-center gap-1 rounded-lg border border-primary/50 bg-surface px-2 py-1.5">
                      <input
                        // eslint-disable-next-line jsx-a11y/no-autofocus -- rename field appears in place of static text on user action; focus must follow it
                        autoFocus
                        aria-label="Conversation name"
                        value={renameValue}
                        onChange={(e) => setRenameValue(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") commitRename();
                          if (e.key === "Escape") setRenamingId(null);
                        }}
                        className="min-w-0 flex-1 bg-transparent text-sm text-app focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={commitRename}
                        aria-label="Save name"
                        className="rounded p-1 text-verified hover:bg-verified/10"
                      >
                        <Check size={14} strokeWidth={2.75} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setRenamingId(null)}
                        aria-label="Cancel"
                        className="rounded p-1 text-muted hover:bg-slate-500/10 hover:text-app"
                      >
                        <X size={14} strokeWidth={2.75} aria-hidden="true" />
                      </button>
                    </div>
                  ) : (
                    <div
                      className={[
                        "group flex items-center gap-2 rounded-lg border px-2.5 py-2 transition-colors duration-150",
                        active
                          ? "border-primary/40 bg-primary/[0.10]"
                          : "border-transparent hover:border-app hover:bg-slate-500/[0.06]",
                      ].join(" ")}
                    >
                      <button
                        type="button"
                        onClick={() => onOpen(c.id)}
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                        title={c.title}
                      >
                        <MessageSquare
                          size={14}
                          strokeWidth={2.25}
                          aria-hidden="true"
                          className={active ? "shrink-0 text-primary-2" : "shrink-0 text-faint"}
                        />
                        <span
                          className={[
                            "min-w-0 flex-1 truncate text-sm",
                            active ? "font-semibold text-app" : "text-muted group-hover:text-app",
                          ].join(" ")}
                        >
                          {c.title}
                        </span>
                        <span className="shrink-0 font-mono text-[10px] text-faint tnum">
                          {relTime(c.updated_at)}
                        </span>
                      </button>
                      <div className="flex shrink-0 items-center opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                        <button
                          type="button"
                          onClick={() => startRename(c)}
                          aria-label="Rename"
                          className="rounded p-1 text-muted hover:bg-slate-500/10 hover:text-app"
                        >
                          <Pencil size={13} strokeWidth={2.25} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDelete(c.id)}
                          aria-label="Delete"
                          className="rounded p-1 text-muted hover:bg-danger/10 hover:text-danger"
                        >
                          <Trash2 size={13} strokeWidth={2.25} aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}

// ===========================================================================
// Hero (empty / new-chat state)
// ===========================================================================

function Hero({ onExample, disabled }: { onExample: (q: string) => void; disabled: boolean }) {
  return (
    <section className="mx-auto max-w-3xl pt-8 text-center sm:pt-16">
      <p className="mb-4 inline-flex items-center gap-2 rounded-full border border-app bg-surface-2 px-3.5 py-1.5 font-mono text-[11px] font-medium uppercase tracking-[0.18em] text-muted">
        <ShieldCheck size={13} strokeWidth={2.5} aria-hidden="true" className="text-verified" />
        Grounded · 2-source corroborated
      </p>
      <h1 className="font-display text-5xl font-semibold leading-[1.02] tracking-tight text-app sm:text-6xl">
        Ask a tax question
      </h1>
      <p className="prose-tax measure mx-auto mt-4 text-base leading-relaxed text-muted">
        Answered <span className="font-semibold text-app">only</span> from your vetted knowledge base.
        A figure is{" "}
        <InlineExplain term="Corroborated">
          <span className="font-semibold text-verified glow-verified-text">Corroborated</span>
        </InlineExplain>{" "}
        when two independent secondary sources agree — not verified against{" "}
        <InlineExplain term="Primary law">primary law</InlineExplain>. Follow-up questions keep the
        thread&apos;s context, and every conversation is saved to your history.
      </p>

      <div className="mt-8 flex flex-wrap items-center justify-center gap-2">
        <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
          Try
        </span>
        {EXAMPLES.map((q) => (
          <button
            key={q}
            type="button"
            onClick={() => onExample(q)}
            disabled={disabled}
            className="cursor-pointer rounded-full border border-app bg-surface px-3.5 py-1.5 text-sm text-muted shadow-sm transition-all duration-200 hover:border-primary/60 hover:text-app hover:shadow-[0_6px_20px_-12px_rgba(59,107,255,0.6)] disabled:cursor-not-allowed disabled:opacity-60"
          >
            {q}
          </button>
        ))}
      </div>
    </section>
  );
}

// ===========================================================================
// User turn
// ===========================================================================

function UserBubble({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl rounded-tr-sm bg-primary px-4 py-2.5 text-[15px] font-medium leading-relaxed text-white shadow-[0_8px_24px_-14px_rgba(59,107,255,0.8)]">
        {text}
      </div>
    </div>
  );
}

// ===========================================================================
// Assistant turn — the rich, grounded answer
// ===========================================================================

function AssistantTurn({
  message,
  question,
  explainCell,
  onExplain,
  showKeyBanner,
  onDismissKeyBanner,
  onNavigateToSettings,
}: {
  message: ChatMessage;
  question: string;
  explainCell: ExplainCell | undefined;
  onExplain: (msgId: number, question: string) => void;
  showKeyBanner: boolean;
  onDismissKeyBanner: () => void;
  onNavigateToSettings?: () => void;
}) {
  const result = message.response;

  // Defensive: an assistant turn should always carry a saved response.
  if (!result) {
    return (
      <div className="rule-verdict prose-tax text-readable pl-5 text-[1.05rem] text-app sm:pl-7">
        {renderAnswer(message.content, { glossary: true, dropCap: false })}
      </div>
    );
  }

  // Prefer the structured Professional-Reasoning Memo when present and usable;
  // otherwise fall back to the flat `answer` prose (the legacy / fallback path
  // for mock mode, parse failures, not_found, and saved conversations).
  const memo = result.not_found ? null : sanitizeMemo(result.memo);

  // Client-ready memo export — the same corroboration honesty as the banner.
  const verdict = result.not_found
    ? "no_match"
    : result.corroboration.verified_claims > 0
      ? result.corroboration.primary_backed
        ? "verified"
        : "corroborated"
      : result.corroboration.total_claims > 0
        ? "single_source"
        : "unconfirmed";
  // Flatten claim citations, de-duped by source+locator+url (Citation ⊇ the
  // MemoExport citation shape, so this passes straight through).
  const memoCitations = Array.from(
    new Map(
      result.claims.flatMap((c) => c.citations).map((c) => [`${c.source}|${c.locator}|${c.url}`, c]),
    ).values(),
  );

  return (
    <div className="space-y-7">
      {result.not_found ? (
        <NotFoundPanel query={result.query} />
      ) : (
        <CorroborationBanner result={result} />
      )}

      {!result.not_found && (
        <div className="flex items-center justify-between gap-3">
          <ModeNotice result={result} />
          {result.answer.trim() && (
            <MemoExportButton
              title={question.trim() ? `TaxLens memo — ${question.trim()}` : "TaxLens memo"}
              question={question}
              answer={result.answer}
              citations={memoCitations}
              verdict={verdict}
              className="ml-auto"
            />
          )}
        </div>
      )}

      {showKeyBanner && (
        <AddKeyBanner
          onAddKey={onNavigateToSettings}
          onDismiss={onDismissKeyBanner}
        />
      )}

      {!result.not_found && (memo ? <MemoView memo={memo} /> : <AnswerBlock result={result} />)}

      {!result.not_found && result.worked_example && (
        <WorkedExampleCard example={result.worked_example} />
      )}

      {!result.not_found && result.relevant_forms && result.relevant_forms.length > 0 && (
        <RelevantFormsCard forms={result.relevant_forms} note={result.forms_note} />
      )}

      {!result.not_found && (
        <TurnExplain
          cell={explainCell}
          onExplain={() => onExplain(message.id, question)}
        />
      )}

      {result.claims.length > 0 && <ClaimsSection claims={result.claims} />}
      {result.passages.length > 0 && <PassagesSection result={result} />}
      {result.macro_context.length > 0 && <MacroSection result={result} />}
    </div>
  );
}

// ===========================================================================
// Corroboration hero
// ===========================================================================

function CorroborationBanner({ result }: { result: AskResponse }) {
  const { corroboration } = result;
  const { verified_claims, total_claims, families_used } = corroboration;
  // "Verified" is reserved for facts backed by PRIMARY authority (statute / treaty
  // text) — none ingested yet — so the honest word today is "Corroborated".
  const primary = !!corroboration.primary_backed;
  const word = primary ? "Verified" : "Corroborated";

  const hasVerified = verified_claims > 0;
  const hasAnyClaims = total_claims > 0;
  const tone = hasVerified ? "verified" : hasAnyClaims ? "warn" : "slate";

  const toneShell: Record<string, string> = {
    verified: "border-verified/40 bg-verified/[0.06] glow-verified",
    warn: "border-warn/45 bg-warn/[0.07] ring-1 ring-warn/20",
    slate: "border-app bg-slate-500/[0.07] ring-1 ring-slate-500/15",
  };

  const Icon = hasVerified ? ShieldCheck : ShieldAlert;
  const iconColor = hasVerified ? "text-verified" : hasAnyClaims ? "text-warn" : "text-faint";

  const headline = hasVerified ? (
    <>
      <InlineExplain term={word}>{word}</InlineExplain> across independent sources
    </>
  ) : hasAnyClaims ? (
    "Single-source — read with caution"
  ) : (
    "No corroborated figures"
  );

  const subline = hasVerified
    ? `${verified_claims} of ${total_claims} figures agree across 2+ independent secondary sources (e.g. PwC, EY) — not verified against primary law. Confirm against the statute or treaty.`
    : hasAnyClaims
      ? "Found in your sources, but no second independent family confirms it yet."
      : "The answer is drawn from supporting text only.";

  return (
    <div
      className={[
        "animate-rise relative overflow-hidden rounded-2xl border p-6 transition-colors duration-200 sm:p-8",
        toneShell[tone],
      ].join(" ")}
    >
      <div className="flex flex-col gap-6 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-4">
          <span
            className={[
              "mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border bg-surface",
              hasVerified
                ? "border-verified/40 shadow-[0_0_28px_-6px_rgba(34,197,94,0.6)] [animation:tl-pulse-glow_3.2s_ease-in-out_infinite]"
                : "border-app shadow-sm",
              iconColor,
            ].join(" ")}
          >
            <Icon size={28} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div>
            <h2
              className={[
                "font-display text-[2rem] font-semibold uppercase leading-[1.05] tracking-tight text-app sm:text-4xl",
                hasVerified ? "glow-verified-text" : "",
              ].join(" ")}
            >
              {headline}
            </h2>
            <p className="text-readable mt-2 max-w-md text-sm leading-relaxed text-muted">{subline}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3 sm:flex-col sm:items-end sm:gap-1">
          <div className="flex items-baseline gap-1 font-mono tnum leading-none">
            <span
              className={[
                "text-6xl font-bold sm:text-7xl",
                iconColor,
                hasVerified ? "glow-verified-text" : "",
              ].join(" ")}
            >
              {verified_claims}
            </span>
            <span className="text-3xl font-medium text-faint sm:text-4xl">/{total_claims}</span>
          </div>
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-muted">
            figures corroborated
          </span>
        </div>
      </div>

      {families_used.length > 0 && (
        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-app/60 pt-5">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.16em] text-faint">
            Sources consulted
          </span>
          {families_used.map((fam) => (
            <SourceChip key={fam} family={fam} />
          ))}
        </div>
      )}
    </div>
  );
}

// ===========================================================================
// Prose answer
// ===========================================================================

function AnswerBlock({ result }: { result: AskResponse }) {
  return (
    <section aria-label="Answer" className="animate-rise">
      <div className="rule-verdict pl-5 sm:pl-7">
        <div className="prose-tax text-readable space-y-1.5 text-[1.075rem] text-app">
          {renderAnswer(result.answer, { glossary: true, dropCap: false })}
        </div>
      </div>
    </section>
  );
}

/**
 * Honest LLM-state notice. Rendered ONCE per assistant turn (above the answer/memo)
 * so it shows on BOTH the flat-answer and the memo paths. `degraded` (key present but
 * failing) takes priority over `mock` (no key) so a 'add a Gemini key' prompt is never
 * shown when a key is configured and merely failing.
 */
function ModeNotice({ result }: { result: AskResponse }) {
  if (result.degraded) {
    return (
      <div className="inline-flex items-center gap-2 rounded-lg border border-danger/45 bg-danger/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-danger">
        <AlertTriangle size={13} strokeWidth={2.25} aria-hidden="true" />
        LLM down — deterministic fallback (configured model failed; figures still grounded, prose is not live)
      </div>
    );
  }
  if (result.mode === "mock") {
    return (
      <div className="inline-flex items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-accent">
        <FlaskConical size={13} strokeWidth={2.25} aria-hidden="true" />
        Demo mode — add a Gemini key for synthesized answers
      </div>
    );
  }
  return null;
}

// ===========================================================================
// "Add your key" banner — subtle, dismissible. Shown on a mock-mode answer when
// the user has no active provider. Additive: the grounded content below stays
// fully visible.
// ===========================================================================

function AddKeyBanner({
  onAddKey,
  onDismiss,
}: {
  onAddKey?: () => void;
  onDismiss: () => void;
}) {
  return (
    <div className="animate-rise flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/[0.06] px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
          <KeyRound size={15} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <p className="text-[13px] leading-relaxed text-muted">
          <span className="font-semibold text-app">Add your own API key</span> to enable
          AI-written answers. The grounded facts below stay available either way.
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-2 sm:pl-3">
        {onAddKey && (
          <button
            type="button"
            onClick={onAddKey}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-primary bg-primary px-3 py-1.5 text-xs font-semibold text-white shadow-[0_0_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
          >
            <KeyRound size={13} strokeWidth={2.5} aria-hidden="true" />
            Add a key
          </button>
        )}
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="inline-flex cursor-pointer items-center justify-center rounded-lg p-1.5 text-muted transition-colors duration-200 hover:bg-slate-500/10 hover:text-app focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2"
        >
          <X size={15} strokeWidth={2.25} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

// ===========================================================================
// Worked example — a grounded, deterministic numeric illustration
// ===========================================================================

const CURRENCY_SYMBOL: Record<string, string> = { USD: "$", EUR: "€", GBP: "£" };

/** Format an amount with the right currency symbol, e.g. "€125,000" or "SGD 125,000". */
function formatMoney(amount: number, currency: string): string {
  const sym = CURRENCY_SYMBOL[currency];
  const n = amount.toLocaleString("en-US");
  return sym ? `${sym}${n}` : `${currency} ${n}`;
}

function WorkedExampleCard({ example }: { example: WorkedExample }) {
  const { rate, base, amount, currency, families, status, narrative, label } = example;
  return (
    <section aria-label="Worked example" className="animate-rise">
      <Card className="overflow-hidden border-accent/30">
        <div className="flex items-center gap-2.5 border-b border-app bg-accent/[0.06] px-5 py-3.5 sm:px-6">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-accent/30 bg-surface text-accent shadow-sm">
            <Calculator size={18} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-semibold leading-none tracking-tight text-app">
              Worked example
            </h3>
            <p className="mt-1 truncate font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              {label}
            </p>
          </div>
          <div className="ml-auto shrink-0">
            <StatusBadge status={status} sourceCount={families.length} />
          </div>
        </div>

        <div className="p-5 sm:p-6">
          <p className="text-readable text-[1.04rem] leading-relaxed text-app">{narrative}</p>

          {/* Compact rate × base = amount breakdown */}
          <div className="mt-5 flex flex-wrap items-stretch gap-2.5">
            <MetricCell label="Rate" value={`${rate}%`} />
            <MetricCell label="Base" value={formatMoney(base, currency)} />
            <MetricCell
              label={
                <>
                  Tax / <InlineExplain term="WHT (withholding tax)">WHT</InlineExplain>
                </>
              }
              value={formatMoney(amount, currency)}
              accent
            />
          </div>

          {families.length > 0 && (
            <div className="mt-4 flex flex-wrap items-center gap-1.5">
              {families.map((fam) => (
                <SourceChip key={fam} family={fam} />
              ))}
            </div>
          )}
        </div>
      </Card>
    </section>
  );
}

function MetricCell({ label, value, accent = false }: { label: ReactNode; value: string; accent?: boolean }) {
  return (
    <div
      className={[
        "relative min-w-[6.5rem] flex-1 rounded-xl border px-4 py-3 text-center",
        accent ? "border-accent/40 bg-accent/[0.08]" : "border-app bg-surface-2",
      ].join(" ")}
    >
      <p className="font-mono text-[10px] font-semibold uppercase tracking-[0.16em] text-faint">
        {label}
      </p>
      <p
        className={[
          "mt-1 font-mono tnum text-2xl font-bold leading-none sm:text-3xl",
          accent ? "text-accent" : "text-app",
        ].join(" ")}
      >
        {value}
      </p>
    </div>
  );
}

// ===========================================================================
// Relevant forms & rules — curated reference data (NOT corroboration-verified)
// ===========================================================================

/** Only allow http(s) links through to an `href` — guards against odd/empty urls. */
function isHttpUrl(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

function RelevantFormsCard({ forms, note }: { forms: FormRule[]; note?: string | null }) {
  const hasNote = typeof note === "string" && note.trim().length > 0;
  return (
    <section aria-label="Relevant forms and rules" className="animate-rise">
      <Card className="overflow-hidden border-primary/25">
        <div className="flex items-center gap-2.5 border-b border-app bg-primary/[0.05] px-5 py-3.5 sm:px-6">
          <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
            <FileText size={18} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 className="font-display text-lg font-semibold leading-none tracking-tight text-app">
              Relevant forms &amp; rules
            </h3>
            <p className="mt-1 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              Reference · not a verified figure
            </p>
          </div>
          <span className="ml-auto inline-flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono tnum text-[11px] font-bold text-primary-2">
            {forms.length}
          </span>
        </div>

        {hasNote && (
          <div className="flex items-start gap-2 border-b border-hairline bg-surface-2/50 px-5 py-3 sm:px-6">
            <span className="mt-px inline-flex shrink-0 items-center gap-1 rounded-md border border-accent/40 bg-accent/10 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-[0.12em] text-accent">
              <Sparkle size={9} strokeWidth={2.5} aria-hidden="true" />
              AI
            </span>
            <p className="text-[13px] italic leading-relaxed text-muted">{note}</p>
          </div>
        )}

        <ul className="max-h-[26rem] divide-y divide-[color:var(--hairline)] overflow-y-auto">
          {forms.map((f, i) => (
            <FormRuleRow key={`${f.iso ?? "x"}-${f.code}-${i}`} form={f} />
          ))}
        </ul>
      </Card>
    </section>
  );
}

function FormRuleRow({ form }: { form: FormRule }) {
  const showSecondary = [form.applies_to, form.deadline, form.thresholds].some(
    (s) => typeof s === "string" && s.trim().length > 0,
  );
  return (
    <li className="px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md border border-app bg-surface-2 px-2 py-0.5 font-mono text-[12px] font-bold text-app">
          {form.code}
        </span>
        <span className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold text-app">
          {form.name}
        </span>
        {isHttpUrl(form.official_url) && (
          <a
            href={form.official_url}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto inline-flex shrink-0 items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted no-underline transition-colors duration-200 hover:text-primary-2 hover:no-underline"
          >
            Official
            <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
          </a>
        )}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {form.category && (
          <span className="inline-flex items-center rounded-full border border-hairline bg-surface-2 px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-muted">
            {form.category.replace(/-/g, " ")}
          </span>
        )}
        {form.authority && (
          <span className="inline-flex items-center gap-1 rounded-full border border-primary/30 bg-primary/[0.08] px-2 py-0.5 font-mono text-[10px] font-semibold uppercase tracking-wide text-primary-2">
            <Landmark size={10} strokeWidth={2.5} aria-hidden="true" />
            {form.authority}
          </span>
        )}
      </div>

      {form.purpose && (
        <p className="mt-2 line-clamp-2 text-[13px] leading-relaxed text-muted">{form.purpose}</p>
      )}

      {showSecondary && (
        <dl className="mt-2 flex flex-col gap-0.5 text-[12px] leading-relaxed text-faint">
          {form.applies_to && form.applies_to.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Applies to</dt>
              <dd className="min-w-0 text-muted">{form.applies_to}</dd>
            </div>
          )}
          {form.deadline && form.deadline.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Deadline</dt>
              <dd className="min-w-0 text-muted">{form.deadline}</dd>
            </div>
          )}
          {form.thresholds && form.thresholds.trim() && (
            <div className="flex gap-1.5">
              <dt className="shrink-0 font-mono uppercase tracking-wide">Thresholds</dt>
              <dd className="min-w-0 text-muted">{form.thresholds}</dd>
            </div>
          )}
        </dl>
      )}
    </li>
  );
}

// ===========================================================================
// Explain mode (per turn)
// ===========================================================================

function TurnExplain({ cell, onExplain }: { cell: ExplainCell | undefined; onExplain: () => void }) {
  const pending = cell?.pending ?? false;
  const error = cell?.error ?? null;
  const result = cell?.result ?? null;
  const hasPanel = pending || error !== null || result !== null;

  return (
    <section aria-label="Explain how this works" className="animate-rise">
      {!result && !error && (
        <button
          type="button"
          onClick={onExplain}
          disabled={pending}
          aria-busy={pending}
          className="group inline-flex cursor-pointer items-center gap-2.5 rounded-xl border border-primary/40 bg-primary/[0.08] px-5 py-3 text-sm font-semibold text-primary-2 shadow-[0_8px_24px_-14px_rgba(59,107,255,0.6)] transition-all duration-200 hover:border-primary/70 hover:bg-primary/[0.14] hover:text-primary hover:shadow-[0_10px_30px_-12px_rgba(59,107,255,0.7)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {pending ? (
            <>
              <Loader2 size={17} strokeWidth={2.5} className="animate-spin" aria-hidden="true" />
              Working out the explanation…
            </>
          ) : (
            <>
              <GraduationCap
                size={18}
                strokeWidth={2.25}
                aria-hidden="true"
                className="transition-transform duration-200 group-hover:-translate-y-0.5"
              />
              Explain how this works
            </>
          )}
        </button>
      )}

      {hasPanel && (
        <div className="mt-5">
          {error !== null ? (
            <ExplainErrorPanel message={error} onRetry={onExplain} />
          ) : pending ? (
            <ExplainLoadingPanel />
          ) : result ? (
            <ExplainPanel result={result} />
          ) : null}
        </div>
      )}
    </section>
  );
}

function ExplainPanel({ result }: { result: AskResponse }) {
  if (result.not_found) {
    return (
      <div className="animate-rise rounded-2xl border border-app bg-slate-500/[0.07] p-6 ring-1 ring-slate-500/15 sm:p-7">
        <div className="flex items-start gap-3.5">
          <span className="mt-0.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-app bg-surface text-faint shadow-sm">
            <SearchX size={22} strokeWidth={2.25} aria-hidden="true" />
          </span>
          <div>
            <h3 className="font-display text-xl font-semibold leading-tight text-app">
              No grounded explanation available
            </h3>
            <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted">
              Your sources don't carry enough on this topic to build a worked, fully-cited
              explanation. The assistant{" "}
              <span className="font-semibold text-app">won't improvise</span> one.
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="animate-rise overflow-hidden rounded-2xl border border-primary/30 bg-primary/[0.05] shadow-[0_18px_50px_-30px_rgba(59,107,255,0.55)] ring-1 ring-primary/10">
      <div className="flex items-center gap-2.5 border-b border-primary/20 bg-primary/[0.06] px-6 py-4">
        <span className="inline-flex h-9 w-9 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
          <BookOpen size={18} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div>
          <h3 className="font-display text-2xl font-semibold leading-none tracking-tight text-app">
            How this works
          </h3>
          <p className="mt-1 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-primary-2/80">
            Plain-English · worked example · cited
          </p>
        </div>
      </div>

      <div className="p-6 sm:p-7">
        <div className="rule-verdict pl-5 sm:pl-6">
          <div className="prose-tax text-readable space-y-1.5 text-[1.04rem] leading-relaxed text-app">
            {renderAnswer(result.answer, { glossary: true, dropCap: false })}
          </div>
        </div>

        {result.degraded ? (
          <div className="mt-6 inline-flex items-center gap-2 rounded-lg border border-danger/45 bg-danger/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-danger">
            <AlertTriangle size={13} strokeWidth={2.25} aria-hidden="true" />
            LLM down — deterministic fallback (configured model failed; figures still grounded, prose is not live)
          </div>
        ) : result.mode === "mock" ? (
          <div className="mt-6 inline-flex items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-1.5 font-mono text-[11px] font-semibold uppercase tracking-wide text-accent">
            <FlaskConical size={13} strokeWidth={2.25} aria-hidden="true" />
            Demo mode — add a Gemini key for a full plain-English walkthrough
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ExplainLoadingPanel() {
  return (
    <div className="animate-fade flex items-center gap-3.5 rounded-2xl border border-primary/25 bg-primary/[0.04] px-6 py-7 text-muted">
      <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-primary/30 bg-primary/5 text-primary-2 shadow-[0_0_24px_-10px_rgba(59,107,255,0.6)]">
        <Loader2 size={22} strokeWidth={2.25} className="animate-spin" aria-hidden="true" />
      </span>
      <p className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.14em]">
        <BookOpen size={14} strokeWidth={2.25} aria-hidden="true" />
        Building a worked, cited explanation…
      </p>
    </div>
  );
}

function ExplainErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="animate-rise rounded-2xl border border-danger/40 bg-danger/[0.07] p-5 ring-1 ring-danger/15 sm:p-6">
      <div className="flex items-start gap-3.5">
        <span className="mt-0.5 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-danger/40 bg-surface text-danger shadow-sm">
          <AlertCircle size={22} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="font-display text-xl font-semibold leading-tight text-app">
            Couldn't build the explanation
          </h3>
          <p className="mt-1.5 break-words text-sm text-muted">{message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-4 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
          >
            <GraduationCap size={15} strokeWidth={2.5} aria-hidden="true" />
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}

// ===========================================================================
// Claims list
// ===========================================================================

function ClaimsSection({ claims }: { claims: Claim[] }) {
  return (
    <section aria-label="Corroborated claims" className="animate-rise">
      <SectionHeader
        icon={<ShieldCheck size={16} strokeWidth={2.25} aria-hidden="true" />}
        title="Corroborated facts"
        count={claims.length}
      />
      <div className="mt-4 space-y-3">
        {claims.map((claim, i) => (
          <ClaimCard key={`${claim.fact_key}-${i}`} claim={claim} />
        ))}
      </div>
    </section>
  );
}

function extractRate(text: string): { value: string; label: string } | null {
  const m = text.match(/(?::\s*|\s)([0-9][0-9.,–—\s–-]*\s*%?)\s*$/);
  if (!m) return null;
  const raw = m[1].trim();
  if (!/[0-9]/.test(raw)) return null;
  const label = text.slice(0, m.index).replace(/[:\s]+$/, "").trim();
  if (!label) return null;
  return { value: raw, label };
}

function ClaimCard({ claim }: { claim: Claim }) {
  const [open, setOpen] = useState(false);
  const citationCount = claim.citations.length;
  const sourceCount = claim.source_families.length;
  const rate = extractRate(claim.text);

  const isVerified = claim.status === "verified";

  return (
    <Card className={["overflow-hidden", isVerified ? "border-verified/30" : ""].join(" ")}>
      <div className="p-5 sm:p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            {rate ? (
              <>
                <div className="flex items-baseline gap-2.5">
                  <span
                    className={[
                      "font-mono tnum text-4xl font-bold leading-none sm:text-5xl",
                      isVerified ? "text-verified" : "text-app",
                    ].join(" ")}
                  >
                    {rate.value}
                  </span>
                </div>
                <p className="mt-2.5 font-display text-base leading-snug text-muted">
                  <GlossaryText>{rate.label}</GlossaryText>
                </p>
              </>
            ) : (
              <p className="font-display text-lg leading-snug text-app">
                <GlossaryText>{claim.text}</GlossaryText>
              </p>
            )}
          </div>
          <div className="shrink-0">
            <StatusBadge status={claim.status} sourceCount={sourceCount} primaryBacked={claim.primary_backed} />
          </div>
        </div>

        {claim.source_families.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5">
            {claim.source_families.map((fam) => (
              <SourceChip key={fam} family={fam} />
            ))}
          </div>
        )}

        {/* Double-check (QC) caution — shown, not hidden, per the 'flag it' policy. */}
        {claim.qc?.status === "caution" && (
          <div
            className={[
              "mt-3 flex items-start gap-2 rounded-lg border px-3 py-2",
              claim.qc.level === "error"
                ? "border-danger/40 bg-danger/[0.07]"
                : "border-warn/40 bg-warn/[0.08]",
            ].join(" ")}
          >
            <AlertTriangle
              size={14}
              strokeWidth={2.5}
              aria-hidden="true"
              className={["mt-0.5 shrink-0", claim.qc.level === "error" ? "text-danger" : "text-warn"].join(" ")}
            />
            <p className={["text-[12px] leading-relaxed", claim.qc.level === "error" ? "text-danger" : "text-warn"].join(" ")}>
              <span className="font-bold uppercase tracking-wide">Needs review</span>
              {claim.qc.note ? <> — {claim.qc.note}</> : null}
            </p>
          </div>
        )}

        {citationCount > 0 && (
          <div className="mt-4">
            <button
              type="button"
              onClick={() => setOpen((v) => !v)}
              aria-expanded={open}
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-md font-mono text-xs font-semibold uppercase tracking-wide text-primary-2 transition-colors duration-200 hover:text-primary"
            >
              <ChevronDown
                size={15}
                strokeWidth={2.5}
                aria-hidden="true"
                className={["transition-transform duration-200", open ? "rotate-180" : ""].join(" ")}
              />
              {open ? "Hide" : "Show"} {citationCount}{" "}
              {citationCount === 1 ? "citation" : "citations"}
            </button>
          </div>
        )}
      </div>

      {open && citationCount > 0 && (
        <ul className="animate-fade divide-y divide-[color:var(--hairline)] border-t border-app bg-app/50">
          {claim.citations.map((c, i) => (
            <li key={`${c.source_slug}-${i}`} className="p-4 sm:px-6 sm:py-5">
              <div className="flex flex-wrap items-center gap-2">
                <SourceChip family={c.source} />
                {c.value && (
                  <span className="rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 font-mono tnum text-sm font-bold text-primary-2">
                    {c.value}
                  </span>
                )}
                {isHttpUrl(c.url) && (
                  <a
                    href={c.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted no-underline transition-colors duration-200 hover:text-primary-2 hover:no-underline"
                  >
                    Open source
                    <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
                  </a>
                )}
              </div>
              {c.locator && <p className="mt-2.5 text-sm font-semibold text-app">{c.locator}</p>}
              {c.snippet && (
                <p className="mt-2 border-l-2 border-primary/40 pl-3 text-sm italic leading-relaxed text-muted">
                  {c.snippet}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

// ===========================================================================
// Supporting passages
// ===========================================================================

function PassagesSection({ result }: { result: AskResponse }) {
  return (
    <section aria-label="Supporting passages" className="animate-rise">
      <SectionHeader
        icon={<Quote size={16} strokeWidth={2.25} aria-hidden="true" />}
        title="Supporting passages"
        count={result.passages.length}
      />
      <div className="mt-4 space-y-3">
        {result.passages.map((p, i) => (
          <Card key={`${p.source_slug}-${p.page_id}-${i}`} className="p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-2">
              <SourceChip family={p.source} />
              {(p.country || p.section) && (
                <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-medium uppercase tracking-wide text-muted">
                  {p.country && <span className="text-app">{p.country}</span>}
                  {p.country && p.section && <span aria-hidden="true">·</span>}
                  {p.section && <span>{p.section.replace(/-/g, " ")}</span>}
                </span>
              )}
              {isHttpUrl(p.url) && (
                <a
                  href={p.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ml-auto inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-muted no-underline transition-colors duration-200 hover:text-primary-2 hover:no-underline"
                >
                  Source
                  <ExternalLink size={12} strokeWidth={2.25} aria-hidden="true" />
                </a>
              )}
            </div>
            {p.title && <p className="mt-2.5 font-display text-base font-semibold text-app">{p.title}</p>}
            {p.snippet && <p className="mt-1.5 text-sm leading-relaxed text-muted">{p.snippet}</p>}
          </Card>
        ))}
      </div>
    </section>
  );
}

// ===========================================================================
// Macro context
// ===========================================================================

function MacroSection({ result }: { result: AskResponse }) {
  return (
    <section aria-label="Macro context" className="animate-rise">
      <SectionHeader
        icon={<BarChart3 size={16} strokeWidth={2.25} aria-hidden="true" />}
        title="Macro context"
        count={result.macro_context.length}
      />
      <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
        {result.macro_context.map((m, i) => (
          <Card key={`${m.source_slug}-${m.indicator}-${i}`} className="px-5 py-4">
            <div className="flex items-center gap-2">
              <SourceChip family={m.family} />
              <span className="font-mono text-[11px] tnum text-faint">{m.year}</span>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="font-mono tnum text-4xl font-bold text-app">{m.value}</span>
              {m.country && <span className="text-sm text-muted">· {m.country}</span>}
            </div>
            <p className="mt-1 text-xs font-medium text-muted">{m.indicator}</p>
          </Card>
        ))}
      </div>
    </section>
  );
}

// ===========================================================================
// States: not-found, error, loading
// ===========================================================================

function NotFoundPanel({ query }: { query: string }) {
  return (
    <div className="animate-rise relative overflow-hidden rounded-2xl border border-app bg-slate-500/[0.08] p-6 ring-1 ring-slate-500/15 sm:p-8">
      <div className="flex items-start gap-4">
        <span className="mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-app bg-surface text-faint shadow-sm">
          <SearchX size={28} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="font-display text-[1.75rem] font-semibold uppercase leading-tight tracking-tight text-app sm:text-3xl">
              Not in your sources
            </h2>
            <StatusBadge status="not_found" />
          </div>
          <p className="mt-3 max-w-2xl text-sm leading-relaxed text-muted">
            Nothing in your vetted knowledge base matched{" "}
            {query ? <span className="font-semibold text-app">“{query}”</span> : "this question"}. The
            assistant <span className="font-semibold text-app">did not guess</span> or invent an
            answer — grounded results only. Try rephrasing, or check the{" "}
            <span className="font-semibold text-app">Sources</span> tab to see what is covered.
          </p>
        </div>
      </div>
    </div>
  );
}

function ErrorPanel({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div className="animate-rise rounded-2xl border border-danger/45 bg-danger/[0.08] p-6 ring-1 ring-danger/20 sm:p-8">
      <div className="flex items-start gap-4">
        <span className="mt-0.5 inline-flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-danger/40 bg-surface text-danger shadow-sm">
          <AlertCircle size={28} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h2 className="font-display text-[1.75rem] font-semibold uppercase leading-tight tracking-tight text-app sm:text-3xl">
            Something went wrong
          </h2>
          <p className="mt-2 break-words text-sm text-muted">{message}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-5 inline-flex cursor-pointer items-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-white shadow-[0_8px_24px_-10px_rgba(59,107,255,0.7)] transition-all duration-200 hover:bg-primary-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-2"
          >
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}

function LoadingPanel({ label = "Corroborating your sources…" }: { label?: string }) {
  return (
    <div className="animate-fade flex flex-col items-center justify-center gap-4 rounded-2xl border border-app bg-surface py-20 text-muted shadow-lg">
      <span className="inline-flex h-14 w-14 items-center justify-center rounded-2xl border border-primary/30 bg-primary/5 text-primary-2 shadow-[0_0_28px_-8px_rgba(59,107,255,0.6)]">
        <Loader2 size={28} strokeWidth={2.25} className="animate-spin" aria-hidden="true" />
      </span>
      <p className="flex items-center gap-2 font-mono text-xs font-semibold uppercase tracking-[0.14em]">
        <Sparkles size={14} strokeWidth={2.25} aria-hidden="true" />
        {label}
      </p>
    </div>
  );
}

// ===========================================================================
// Shared
// ===========================================================================

function SectionHeader({
  icon,
  title,
  count,
}: {
  icon: React.ReactNode;
  title: string;
  count: number;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <span className="inline-flex items-center justify-center text-primary-2">{icon}</span>
      <h3 className="font-display text-xl font-semibold uppercase tracking-tight text-app">{title}</h3>
      <span className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary/15 px-1.5 font-mono tnum text-[11px] font-bold text-primary-2">
        {count}
      </span>
      <span className="ml-1 hidden h-px flex-1 bg-[color:var(--hairline)] sm:block" aria-hidden="true" />
    </div>
  );
}
