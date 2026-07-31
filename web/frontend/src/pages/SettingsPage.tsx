import {
  useCallback,
  useEffect,
  useState,
  type ComponentType,
} from "react";
import {
  KeyRound,
  Sparkles,
  Loader2,
  AlertCircle,
  Check,
  Save,
  Trash2,
  ExternalLink,
  ShieldCheck,
  RefreshCw,
  Bot,
  CircleDot,
  Circle,
} from "lucide-react";
import type { LucideProps } from "lucide-react";
import Card from "../components/Card";
import {
  getKeys,
  saveKey,
  deleteKey,
  setActiveProvider,
  type KeysResponse,
  type ProviderKeyInfo,
  type LlmProvider,
} from "../lib/api";

// =============================================================================
// Settings — API Keys (Bring-Your-Own-Key).
// Each user manages their own LLM key per provider. Keys are stored ENCRYPTED
// server-side and only ever returned masked (last 4 chars) — never shown in full
// again after entry. Without an active key the app stays useful in grounded mode
// (citations / corroboration / worked examples / forms); only AI-written answers,
// the feed digest, and AI form-notes are gated until a key is added.
// =============================================================================

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Per-provider presentation metadata (icon + where to get a key + optional
 * provider-specific help). The card grid itself is fully data-driven from the
 * `/api/keys` `providers[]` list, so any provider the backend adds shows up
 * automatically; this table only enriches the presentation. Unknown providers
 * fall back to a generic icon via `metaFor` and simply skip the extra hints.
 */
const PROVIDER_META: Record<
  LlmProvider,
  {
    Icon: ComponentType<LucideProps>;
    keyUrl: string;
    /** Short console name for the "get a key" link (defaults to the provider label). */
    keyUrlLabel?: string;
    /** Expected key prefix, shown as a formatting hint (e.g. "nvapi-…"). */
    keyFormat?: string;
    /** One-line pitch shown under the card header (e.g. free open models). */
    note?: string;
  }
> = {
  gemini: { Icon: Sparkles, keyUrl: "https://aistudio.google.com/app/apikey" },
  openai: { Icon: Bot, keyUrl: "https://platform.openai.com/api-keys" },
  anthropic: { Icon: KeyRound, keyUrl: "https://console.anthropic.com/settings/keys" },
  nvidia: {
    Icon: Sparkles,
    keyUrl: "https://build.nvidia.com",
    keyUrlLabel: "build.nvidia.com",
    keyFormat: "nvapi-…",
    note: "Free to start — NVIDIA hosts strong open models like Llama 3.3 70B at no cost.",
  },
};

function metaFor(provider: LlmProvider) {
  return PROVIDER_META[provider] ?? { Icon: KeyRound, keyUrl: "" };
}

// -----------------------------------------------------------------------------
// Page
// -----------------------------------------------------------------------------

export default function SettingsPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [data, setData] = useState<KeysResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setData(await getKeys());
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

  const active = data?.active ?? null;
  const connectedCount = (data?.providers ?? []).filter((p) => p.connected).length;

  return (
    <section className={embedded ? "" : "py-10"}>
      {/* ---- Page header (hidden when embedded inside the Admin console) ---- */}
      {!embedded && (
        <header className="animate-rise">
          <div className="flex items-center gap-2.5">
            <KeyRound
              size={22}
              strokeWidth={2.25}
              aria-hidden="true"
              className="text-primary dark:text-primary-2"
            />
            <span className="text-xs font-bold uppercase tracking-[0.18em] text-muted">
              Your API keys
            </span>
          </div>
          <h1 className="mt-3 font-display text-4xl font-semibold tracking-tight text-app sm:text-5xl">
            API keys
          </h1>
          <p className="mt-4 max-w-2xl text-[15px] leading-relaxed text-muted">
            Bring your own LLM key. Each user supplies their own key for Gemini, OpenAI,
            Anthropic, or NVIDIA — it is stored{" "}
            <span className="font-semibold text-app">encrypted server-side</span> and{" "}
            <span className="font-semibold text-app">never shown again in full</span> after you
            save it. Pick one provider as active for your requests.
          </p>

          {/* Grounded-mode reassurance — the app still works with no key. */}
          <div className="mt-5 flex max-w-2xl items-start gap-2.5 rounded-xl border border-app bg-surface-2/60 px-4 py-3">
            <ShieldCheck
              size={16}
              strokeWidth={2.25}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-verified"
            />
            <p className="text-[13px] leading-relaxed text-muted">
              Without a key, TaxLens still works in{" "}
              <span className="font-semibold text-app">grounded mode</span> — citations,
              corroboration, worked examples, and forms are all available. Only{" "}
              <span className="font-semibold text-app">AI-written answers</span>, the{" "}
              <span className="font-semibold text-app">feed digest</span>, and{" "}
              <span className="font-semibold text-app">AI form-notes</span> are off until you add
              a key.
            </p>
          </div>
        </header>
      )}

      {/* ---- Cards --------------------------------------------------- */}
      <div className={embedded ? "" : "mt-8"}>
        {error ? (
          <Card className="flex flex-col items-start gap-3 border-danger/40 p-5 sm:flex-row">
            <AlertCircle
              size={20}
              strokeWidth={2.25}
              aria-hidden="true"
              className="mt-0.5 shrink-0 text-danger"
            />
            <div className="min-w-0 flex-1">
              <h3 className="font-display text-lg font-semibold text-app">
                Couldn&apos;t load your keys
              </h3>
              <p className="mt-1 break-words text-sm text-muted">{error}</p>
            </div>
            <button
              type="button"
              onClick={() => void load()}
              disabled={loading}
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
                className={loading ? "animate-spin" : ""}
              />
              Retry
            </button>
          </Card>
        ) : data === null ? (
          <Card className="flex items-center justify-center gap-3 p-12 text-muted">
            <Loader2
              size={18}
              strokeWidth={2.25}
              aria-hidden="true"
              className="animate-spin"
            />
            <span className="text-sm">Loading your keys…</span>
          </Card>
        ) : (
          <>
            <div className="mb-5 flex flex-wrap items-center gap-2 font-mono text-[11px] font-semibold uppercase tracking-[0.14em] text-muted">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-app bg-app/40 px-3 py-1">
                {connectedCount} of {data.providers.length} connected
              </span>
              <span
                className={[
                  "inline-flex items-center gap-1.5 rounded-full px-3 py-1 ring-1",
                  active
                    ? "bg-verified/15 text-verified ring-verified/40"
                    : "bg-slate-500/15 text-muted ring-slate-500/30",
                ].join(" ")}
              >
                <Bot size={12} strokeWidth={2.5} aria-hidden="true" />
                {active
                  ? `Active: ${labelFor(data.providers, active)}`
                  : "No active provider — grounded mode"}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              {data.providers.map((info, i) => (
                <ProviderCard
                  key={info.provider}
                  info={info}
                  active={active}
                  index={i}
                  onChanged={load}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </section>
  );
}

function labelFor(providers: ProviderKeyInfo[], provider: LlmProvider): string {
  return providers.find((p) => p.provider === provider)?.label ?? provider;
}

// -----------------------------------------------------------------------------
// Provider card
// -----------------------------------------------------------------------------

function ProviderCard({
  info,
  active,
  index,
  onChanged,
}: {
  info: ProviderKeyInfo;
  active: LlmProvider | null;
  index: number;
  /** Refetch the authoritative keys state after any mutation. */
  onChanged: () => Promise<void>;
}) {
  const { Icon, keyUrl, keyUrlLabel, keyFormat, note } = metaFor(info.provider);
  const isActive = active === info.provider;

  // Controlled key input (the ONLY place the raw key lives — cleared on success).
  const [keyValue, setKeyValue] = useState("");
  // Model picker — default to the saved model, else the first suggested model.
  const [model, setModel] = useState(info.model ?? info.models[0] ?? "");

  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveOk, setSaveOk] = useState(false);
  const [rateLimited, setRateLimited] = useState(false);

  const [removing, setRemoving] = useState(false);
  const [activating, setActivating] = useState(false);
  const [rowError, setRowError] = useState<string | null>(null);

  // When the server state changes (e.g. a refetch after save), re-sync the model
  // picker default if the user hasn't diverged into a custom choice.
  useEffect(() => {
    setModel((m) => m || info.model || info.models[0] || "");
  }, [info.model, info.models]);

  const onSave = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      const key = keyValue.trim();
      if (!key || saving) return;
      setSaving(true);
      setSaveError(null);
      setSaveOk(false);
      setRateLimited(false);
      setRowError(null);
      try {
        const res = await saveKey(
          info.provider,
          key,
          model.trim() || undefined,
        );
        // Never keep the raw key around once it's been accepted.
        setKeyValue("");
        setSaveOk(true);
        setRateLimited(!!res.rate_limited);
        await onChanged();
      } catch (err) {
        // The server returns 400 with a message for a rejected key — surface it.
        setSaveError(errMsg(err));
      } finally {
        setSaving(false);
      }
    },
    [keyValue, model, saving, info.provider, onChanged],
  );

  const onRemove = useCallback(async () => {
    if (removing) return;
    const ok = window.confirm(
      `Remove your ${info.label} key?\n\nThis deletes the stored encrypted key. You can add a new one anytime.`,
    );
    if (!ok) return;
    setRemoving(true);
    setRowError(null);
    setSaveOk(false);
    try {
      await deleteKey(info.provider);
      await onChanged();
    } catch (err) {
      setRowError(errMsg(err));
    } finally {
      setRemoving(false);
    }
  }, [removing, info.provider, info.label, onChanged]);

  const onActivate = useCallback(async () => {
    if (activating || isActive || !info.connected) return;
    setActivating(true);
    setRowError(null);
    try {
      await setActiveProvider(info.provider);
      await onChanged();
    } catch (err) {
      setRowError(errMsg(err));
    } finally {
      setActivating(false);
    }
  }, [activating, isActive, info.connected, info.provider, onChanged]);

  return (
    <Card
      className={[
        "animate-rise overflow-hidden",
        isActive ? "border-verified/40 ring-1 ring-verified/20" : "",
      ].join(" ")}
      style={{ animationDelay: `${Math.min(index, 6) * 50}ms` }}
    >
      {/* Header — provider identity + connection status */}
      <div className="flex items-center gap-3 border-b border-hairline px-5 py-4">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-primary/30 bg-surface text-primary-2 shadow-sm">
          <Icon size={20} strokeWidth={2.25} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="font-display text-lg font-semibold leading-tight text-app">
            {info.label}
          </h2>
          {info.connected ? (
            <p className="mt-0.5 inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-verified">
              <Check size={12} strokeWidth={3} aria-hidden="true" />
              Connected · ••••{info.key_hint}
            </p>
          ) : (
            <p className="mt-0.5 font-mono text-[11px] font-medium uppercase tracking-wide text-faint">
              Not connected
            </p>
          )}
        </div>
        {isActive && (
          <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-verified/15 px-2.5 py-1 text-[10px] font-bold uppercase tracking-wide text-verified ring-1 ring-verified/40">
            <Bot size={11} strokeWidth={2.5} aria-hidden="true" />
            Active
          </span>
        )}
      </div>

      {/* Provider-specific pitch (e.g. NVIDIA's free open models). */}
      {note && (
        <p className="border-b border-hairline bg-surface-2/40 px-5 py-2.5 text-[12px] leading-relaxed text-muted">
          {note}
        </p>
      )}

      <form onSubmit={onSave} className="p-5">
        {/* Model picker */}
        <label
          htmlFor={`key-model-${info.provider}`}
          className="mb-1.5 block text-xs font-semibold uppercase tracking-[0.1em] text-muted"
        >
          Model
        </label>
        <select
          id={`key-model-${info.provider}`}
          value={model}
          onChange={(e) => {
            setModel(e.target.value);
            if (saveOk) setSaveOk(false);
          }}
          disabled={info.models.length === 0}
          className={[
            "w-full cursor-pointer rounded-lg border border-app bg-surface-2 px-3 py-2 text-sm font-semibold text-app",
            "transition-colors duration-200 hover:border-primary/40",
            "focus:outline-none focus:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
            "disabled:cursor-not-allowed disabled:opacity-60",
          ].join(" ")}
        >
          {info.models.length === 0 ? (
            <option value="">Default model</option>
          ) : (
            info.models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))
          )}
        </select>

        {/* Key input */}
        <label
          htmlFor={`key-input-${info.provider}`}
          className="mb-1.5 mt-4 flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted"
        >
          <span>{info.connected ? "Replace key" : "API key"}</span>
          {keyFormat && (
            <span className="rounded bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] font-medium normal-case tracking-normal text-faint">
              {keyFormat}
            </span>
          )}
        </label>
        <input
          id={`key-input-${info.provider}`}
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={keyValue}
          onChange={(e) => {
            setKeyValue(e.target.value);
            if (saveError) setSaveError(null);
            if (saveOk) setSaveOk(false);
            if (rateLimited) setRateLimited(false);
          }}
          placeholder={`Paste your ${info.label} API key`}
          className={[
            "w-full rounded-lg border bg-surface-2 px-3 py-2 font-mono text-sm text-app",
            "placeholder:text-faint transition-colors duration-200",
            "focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-2 focus-visible:ring-offset-2 focus-visible:ring-offset-[color:var(--surface)]",
            saveError ? "border-danger/60" : "border-app focus:border-primary/60",
          ].join(" ")}
        />

        {/* Where do I get a key? */}
        {keyUrl && (
          <p className="mt-1.5 text-[11px] leading-relaxed text-faint">
            Where do I get a key?{" "}
            <a
              href={keyUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-primary-2 no-underline transition-colors duration-200 hover:text-primary hover:no-underline"
            >
              {keyUrlLabel ?? `${info.label} console`}
              <ExternalLink size={11} strokeWidth={2.5} aria-hidden="true" />
            </a>
          </p>
        )}

        {/* Actions */}
        <div className="mt-4 flex flex-wrap items-center gap-2.5">
          <button
            type="submit"
            disabled={saving || !keyValue.trim()}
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
            {saving ? "Validating…" : info.connected ? "Update key" : "Save key"}
          </button>

          {info.connected && (
            <button
              type="button"
              onClick={() => void onRemove()}
              disabled={removing}
              className={[
                "inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold",
                "border border-app bg-surface text-muted",
                "transition-colors duration-200",
                "hover:border-danger/50 hover:bg-danger/10 hover:text-danger",
                "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger/60",
                "disabled:cursor-wait disabled:opacity-60",
              ].join(" ")}
            >
              {removing ? (
                <Loader2 size={14} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
              ) : (
                <Trash2 size={14} strokeWidth={2.25} aria-hidden="true" />
              )}
              Remove
            </button>
          )}

          {/* Use-for-my-requests control */}
          <button
            type="button"
            onClick={() => void onActivate()}
            disabled={!info.connected || isActive || activating}
            aria-pressed={isActive}
            title={
              !info.connected
                ? "Add a key first to use this provider"
                : isActive
                  ? "This provider is used for your requests"
                  : "Use this provider for your requests"
            }
            className={[
              "ml-auto inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold",
              "transition-colors duration-200",
              "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
              isActive
                ? "border border-verified/40 bg-verified/10 text-verified"
                : "border border-app bg-surface text-muted hover:border-primary/50 hover:text-primary-2",
              "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:border-app disabled:hover:text-muted",
            ].join(" ")}
          >
            {activating ? (
              <Loader2 size={13} strokeWidth={2.5} aria-hidden="true" className="animate-spin" />
            ) : isActive ? (
              <CircleDot size={13} strokeWidth={2.5} aria-hidden="true" />
            ) : (
              <Circle size={13} strokeWidth={2.5} aria-hidden="true" />
            )}
            {isActive ? "In use" : "Use for my requests"}
          </button>
        </div>

        {/* Feedback */}
        {saveOk && (
          <p className="mt-3 flex items-start gap-2 text-sm text-verified">
            <Check size={15} strokeWidth={2.5} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span>
              Connected ✓
              {rateLimited && (
                <span className="ml-1 text-muted">
                  — key valid but currently rate-limited.
                </span>
              )}
            </span>
          </p>
        )}
        {saveError && (
          <p className="mt-3 flex items-start gap-2 text-sm text-danger">
            <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span className="break-words">{saveError}</span>
          </p>
        )}
        {rowError && (
          <p className="mt-3 flex items-start gap-2 text-sm text-danger">
            <AlertCircle size={15} strokeWidth={2.25} aria-hidden="true" className="mt-0.5 shrink-0" />
            <span className="break-words">{rowError}</span>
          </p>
        )}
      </form>
    </Card>
  );
}
