import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronsUpDown, Search, Check } from "lucide-react";
import type { CountryInfo } from "../lib/api";

interface CountrySelectProps {
  /** Selected jurisdiction, as an ISO-2 code (""/absent = nothing selected). */
  value: string;
  /** Called with the chosen country's ISO-2 code. */
  onChange: (iso2: string) => void;
  /** The full directory to choose from (already fetched by the caller). */
  countries: CountryInfo[];
  /** Shown on the trigger when nothing is selected. */
  placeholder?: string;
  /** Optional predicate to narrow which countries are selectable/visible. */
  filter?: (c: CountryInfo) => boolean;
  /** ISO-2 codes rendered but not selectable (e.g. already picked elsewhere). */
  disabledIsos?: string[];
}

/**
 * A searchable single-select combobox for jurisdictions. Type to filter the
 * passed `countries` by name or ISO code; navigate with ↑/↓, choose with Enter,
 * close with Esc or an outside click. `value`/`onChange` speak ISO-2. Styled with
 * the shared theme tokens (bg-surface / text-app / border-app) and fully
 * keyboard- and screen-reader-accessible.
 */
export default function CountrySelect({
  value,
  onChange,
  countries,
  placeholder = "Select a country…",
  filter,
  disabledIsos = [],
}: CountrySelectProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const rootRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLUListElement | null>(null);

  const listboxId = useId();
  const disabledSet = useMemo(
    () => new Set(disabledIsos.map((c) => c.toUpperCase())),
    [disabledIsos],
  );

  // The base set of selectable countries (honoring the optional `filter`).
  const pool = useMemo(
    () => (filter ? countries.filter(filter) : countries),
    [countries, filter],
  );

  // The selected country, if it's known to us.
  const selected = useMemo(
    () => countries.find((c) => c.iso2.toUpperCase() === value.toUpperCase()) ?? null,
    [countries, value],
  );

  // The visible, search-filtered options (by name or ISO-2/ISO-3).
  const options = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return pool;
    return pool.filter(
      (c) =>
        c.name.toLowerCase().includes(q) ||
        c.iso2.toLowerCase().includes(q) ||
        c.iso3.toLowerCase().includes(q),
    );
  }, [pool, query]);

  // When the popup opens, focus the search box and start the cursor on the
  // selected row (or the first row) so ↑/↓ has a sensible anchor.
  useEffect(() => {
    if (!open) return;
    setQuery("");
    const idx = selected
      ? Math.max(0, options.findIndex((c) => c.iso2 === selected.iso2))
      : 0;
    setActive(idx < 0 ? 0 : idx);
    // Focus after the popup paints.
    const t = window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => window.clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Keep the active index in range as the filtered list shrinks/grows.
  useEffect(() => {
    setActive((a) => (options.length === 0 ? 0 : Math.min(a, options.length - 1)));
  }, [options.length]);

  // Keep the active option scrolled into view.
  useEffect(() => {
    if (!open) return;
    const el = listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`);
    el?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  // Close on any click outside the component.
  useEffect(() => {
    if (!open) return;
    function onPointerDown(e: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  function isDisabled(c: CountryInfo): boolean {
    return disabledSet.has(c.iso2.toUpperCase());
  }

  // Move the highlight to the next enabled option in a direction (+1 / -1).
  function moveActive(dir: 1 | -1) {
    if (options.length === 0) return;
    let next = active;
    for (let i = 0; i < options.length; i++) {
      next = (next + dir + options.length) % options.length;
      if (!isDisabled(options[next])) break;
    }
    setActive(next);
  }

  function choose(c: CountryInfo | undefined) {
    if (!c || isDisabled(c)) return;
    onChange(c.iso2);
    setOpen(false);
  }

  function onInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        moveActive(1);
        break;
      case "ArrowUp":
        e.preventDefault();
        moveActive(-1);
        break;
      case "Enter":
        e.preventDefault();
        choose(options[active]);
        break;
      case "Escape":
        e.preventDefault();
        setOpen(false);
        break;
      case "Tab":
        setOpen(false);
        break;
    }
  }

  function onTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (open) return;
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
    }
  }

  const activeOptionId =
    open && options[active] ? `${listboxId}-opt-${options[active].iso2}` : undefined;

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onTriggerKeyDown}
        className={[
          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg",
          "border border-app bg-surface-2 px-3 py-2 text-left text-sm font-semibold text-app",
          "transition-colors duration-150 hover:border-primary-2/60",
          "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
        ].join(" ")}
      >
        <span className={selected ? "truncate" : "truncate text-muted"}>
          {selected ? selected.name : placeholder}
        </span>
        <ChevronsUpDown
          size={15}
          strokeWidth={2.25}
          aria-hidden="true"
          className="shrink-0 text-faint"
        />
      </button>

      {open && (
        <div
          className={[
            "absolute z-50 mt-1 w-full min-w-[14rem] overflow-hidden rounded-lg",
            "border border-app bg-surface shadow-xl shadow-black/20",
            "transition-opacity duration-150",
          ].join(" ")}
        >
          <div className="flex items-center gap-2 border-b border-app px-2.5 py-2">
            <Search size={15} strokeWidth={2.25} aria-hidden="true" className="shrink-0 text-faint" />
            <input
              ref={inputRef}
              type="text"
              role="combobox"
              aria-autocomplete="list"
              aria-expanded={open}
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              aria-label="Search countries"
              placeholder="Type to filter…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setActive(0);
              }}
              onKeyDown={onInputKeyDown}
              className={[
                "w-full bg-transparent text-sm text-app placeholder:text-faint",
                "focus:outline-none",
              ].join(" ")}
            />
          </div>

          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label="Countries"
            className="max-h-64 overflow-y-auto py-1"
          >
            {options.length === 0 ? (
              <li className="px-3 py-2 text-sm text-muted" role="option" aria-selected={false}>
                No matches.
              </li>
            ) : (
              options.map((c, i) => {
                const isActive = i === active;
                const isSelected = selected?.iso2 === c.iso2;
                const disabled = isDisabled(c);
                return (
                  <li
                    key={c.iso2}
                    id={`${listboxId}-opt-${c.iso2}`}
                    role="option"
                    aria-selected={isSelected}
                    aria-disabled={disabled || undefined}
                    data-index={i}
                    onMouseEnter={() => !disabled && setActive(i)}
                    onClick={() => choose(c)}
                    className={[
                      "flex items-center justify-between gap-2 px-3 py-2 text-sm",
                      disabled
                        ? "cursor-not-allowed text-faint opacity-60"
                        : "cursor-pointer text-app",
                      !disabled && isActive ? "bg-primary/15" : "",
                    ].join(" ")}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate">{c.name}</span>
                      <span className="shrink-0 font-mono text-[11px] font-bold uppercase text-faint">
                        {c.iso2}
                      </span>
                    </span>
                    {isSelected && (
                      <Check
                        size={15}
                        strokeWidth={2.5}
                        aria-hidden="true"
                        className="shrink-0 text-primary-2"
                      />
                    )}
                  </li>
                );
              })
            )}
          </ul>
        </div>
      )}
    </div>
  );
}
