// -----------------------------------------------------------------------------
// TaxLens profile context — personalization + "own brain".
// Fetches the signed-in user's profile once on mount (getProfile) and exposes it
// to the app so every surface can feel personalized to an AI-skeptical ORG tax
// pro by name/role and can seed AI prompts with a lean personalization context.
//
// Reading-level seeding: the profile carries `reading_default`. We apply it via
// useReading().setLevel ONLY when the user hasn't already chosen a reading level
// this session — i.e. there is no persisted `localStorage["tl-reading"]` choice.
// (reading.tsx defaults to "pro" and only writes the key on an explicit set, so
// an absent key means "no user override yet" and it's safe to honor the profile
// default; a present key means the user's own choice wins.)
//
// Resilient by design: getProfile()/updateProfile() failures never throw out of
// the provider — the profile simply stays null and the app keeps working. All
// window/localStorage access is SSR-safe guarded.
// -----------------------------------------------------------------------------

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { getProfile, updateProfile, type Profile } from "./api";
import { useReading } from "./reading";

const READING_STORAGE_KEY = "tl-reading";

interface ProfileContextValue {
  /** The signed-in user's profile, or null when absent / not yet loaded / on error. */
  profile: Profile | null;
  /** True while the initial profile fetch is in flight. */
  loading: boolean;
  /** Re-fetch the profile from the server (never throws). */
  refresh: () => void;
  /**
   * Persist a partial profile update (POST /api/profile) and reflect the returned
   * full profile locally. Rejects on API failure so callers (e.g. a settings form)
   * can surface an error, but the provider itself never crashes.
   */
  update: (patch: Partial<Profile>) => Promise<void>;
  /** A short personalized greeting for empty states / the header (empty-safe). */
  greeting: string;
}

const ProfileContext = createContext<ProfileContextValue | null>(null);

/** True if the user already chose a reading level this session (persisted key present). SSR-safe. */
function hasReadingOverride(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return localStorage.getItem(READING_STORAGE_KEY) != null;
  } catch {
    // Storage unavailable (private mode / disabled): treat as no explicit override.
    return false;
  }
}

/** Derive a friendly greeting from the profile. Empty-safe: never returns "". */
function greetingFor(profile: Profile | null): string {
  const name = profile?.display_name?.trim();
  const role = profile?.role_title?.trim();
  if (name && role) return `Welcome back, ${name} — ${role}.`;
  if (name) return `Welcome back, ${name}.`;
  return "Welcome to TaxLens.";
}

export function ProfileProvider({ children }: { children: ReactNode }) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const { setLevel } = useReading();

  // Guard against setting state after unmount (StrictMode double-invoke safe).
  const mounted = useRef(true);
  // Only auto-apply the profile's reading default once, and only if the user
  // hadn't already overridden the reading level this session at first load.
  const appliedDefaultRef = useRef(false);
  const canSeedReadingRef = useRef<boolean>(!hasReadingOverride());

  const applyReadingDefault = useCallback(
    (p: Profile) => {
      if (appliedDefaultRef.current) return;
      if (!canSeedReadingRef.current) return;
      appliedDefaultRef.current = true;
      if (p.reading_default === "plain" || p.reading_default === "pro") {
        setLevel(p.reading_default);
      }
    },
    [setLevel],
  );

  const load = useCallback(() => {
    setLoading(true);
    getProfile()
      .then((p) => {
        if (!mounted.current) return;
        setProfile(p);
        applyReadingDefault(p);
      })
      .catch(() => {
        // Never throw: a failed fetch just leaves the profile null.
        if (mounted.current) setProfile(null);
      })
      .finally(() => {
        if (mounted.current) setLoading(false);
      });
  }, [applyReadingDefault]);

  // Fetch the profile once on mount.
  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const refresh = useCallback(() => {
    load();
  }, [load]);

  const update = useCallback(async (patch: Partial<Profile>) => {
    const updated = await updateProfile(patch);
    if (mounted.current) setProfile(updated);
  }, []);

  const greeting = useMemo(() => greetingFor(profile), [profile]);

  const value = useMemo<ProfileContextValue>(
    () => ({ profile, loading, refresh, update, greeting }),
    [profile, loading, refresh, update, greeting],
  );

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

/** Access the profile context. Must be used within <ProfileProvider>. */
export function useProfile(): ProfileContextValue {
  const ctx = useContext(ProfileContext);
  if (!ctx) {
    throw new Error("useProfile() must be used within <ProfileProvider>.");
  }
  return ctx;
}
