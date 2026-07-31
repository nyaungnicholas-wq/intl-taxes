// -----------------------------------------------------------------------------
// TaxLens reading-level context.
// Two registers for the same grounded answers:
//   "pro"   → the professional tax register (default; the 17px scale in index.css).
//   "plain" → Plain English: shorter sentences, jargon expanded. Sets
//             html[data-reading="plain"], which index.css nudges to a larger,
//             calmer type scale (see §2 of BUILD_CONTRACT.md).
// The level persists to localStorage["tl-reading"] and is mirrored onto
// document.documentElement.dataset.reading on mount and every change. It is also
// passed to backend AI calls as `level` so the model answers in the chosen register.
// All window/document access is SSR-safe guarded.
// -----------------------------------------------------------------------------

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { ReadingLevel } from "./api";

export type { ReadingLevel };

const STORAGE_KEY = "tl-reading";
const DEFAULT_LEVEL: ReadingLevel = "pro";

interface ReadingContextValue {
  /** The active reading register. */
  level: ReadingLevel;
  /** Set the register explicitly (persists + reflects onto <html>). */
  setLevel: (level: ReadingLevel) => void;
  /** Flip between "plain" and "pro". */
  toggle: () => void;
}

const ReadingContext = createContext<ReadingContextValue | null>(null);

/** Read the persisted level, defaulting to "pro". SSR-safe. */
function storedLevel(): ReadingLevel {
  if (typeof window === "undefined") return DEFAULT_LEVEL;
  try {
    return localStorage.getItem(STORAGE_KEY) === "plain" ? "plain" : "pro";
  } catch {
    // localStorage may be unavailable (private mode, disabled storage).
    return DEFAULT_LEVEL;
  }
}

/** Mirror the level onto <html data-reading> and persist it. SSR-safe. */
function applyLevel(level: ReadingLevel) {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.reading = level;
  }
  try {
    localStorage.setItem(STORAGE_KEY, level);
  } catch {
    /* storage unavailable; the register still applies for this session */
  }
}

export function ReadingProvider({ children }: { children: ReactNode }) {
  const [level, setLevelState] = useState<ReadingLevel>(() => storedLevel());

  // Reflect the level onto <html> on mount and whenever it changes.
  useEffect(() => {
    applyLevel(level);
  }, [level]);

  const setLevel = useCallback((next: ReadingLevel) => {
    setLevelState(next);
  }, []);

  const toggle = useCallback(() => {
    setLevelState((prev) => (prev === "plain" ? "pro" : "plain"));
  }, []);

  const value = useMemo<ReadingContextValue>(
    () => ({ level, setLevel, toggle }),
    [level, setLevel, toggle],
  );

  return <ReadingContext.Provider value={value}>{children}</ReadingContext.Provider>;
}

/** Access the reading context. Must be used within <ReadingProvider>. */
export function useReading(): ReadingContextValue {
  const ctx = useContext(ReadingContext);
  if (!ctx) {
    throw new Error("useReading() must be used within <ReadingProvider>.");
  }
  return ctx;
}
