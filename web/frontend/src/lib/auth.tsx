// -----------------------------------------------------------------------------
// TaxLens auth context.
// Provides the current company user and the two-step (2FA) sign-in actions:
//   requestCode(email) → emails a verification code (returns the request result,
//                        incl. dev_code in demo mode, for the UI).
//   verifyCode(email, code) → on success sets the user.
//   logout() → ends the session.
// On mount, if a token exists in localStorage, the session is restored by
// calling authMe(); any failure clears the token and drops to logged-out.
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
import {
  authRequestCode,
  authVerifyCode,
  authLogout,
  authMe,
  demoLogin,
  guestLogin,
  type AuthUser,
  type RequestCodeResponse,
} from "./api";

interface AuthContextValue {
  /** The signed-in company user, or null when logged out. */
  user: AuthUser | null;
  /** True while restoring an existing session on first mount. */
  loading: boolean;
  /**
   * Step 1: request an emailed verification code. Resolves to the request
   * result (including `dev_code` in demo mode) so the UI can guide the user.
   * Throws RateLimitError on 429.
   */
  requestCode: (email: string) => Promise<RequestCodeResponse>;
  /**
   * Step 2: verify the emailed code. On success sets the user and resolves to
   * it; throws AccessDeniedError (invalid/expired) or RateLimitError (locked).
   */
  verifyCode: (email: string, code: string) => Promise<AuthUser>;
  /**
   * ENV-GATED demo sign-in (no email/SMTP). Only works when the backend has
   * TAXLENS_DEMO_PASSWORD set; otherwise throws AccessDeniedError (404 → disabled).
   * On success sets the user, like verifyCode.
   */
  demoSignIn: (email: string, password: string) => Promise<AuthUser>;
  /** Anonymous ask-only session; works only when the backend enables guest access. */
  guestSignIn: () => Promise<AuthUser>;
  /** End the session and return to the login screen. */
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  // Guard against setting state after unmount (StrictMode double-invoke safe).
  const mounted = useRef(true);

  // Restore the session on mount. Works via the httpOnly session cookie (new logins)
  // OR a legacy localStorage token (older sessions) — authMe() sends both. A 401 just
  // means logged-out. We always ask the server rather than gating on a JS-readable token.
  useEffect(() => {
    mounted.current = true;

    authMe()
      .then((u) => {
        if (mounted.current) setUser(u);
      })
      .catch(() => {
        // authMe() already clears any legacy token on 401; reflect logged-out state.
        if (mounted.current) setUser(null);
      })
      .finally(() => {
        if (mounted.current) setLoading(false);
      });

    return () => {
      mounted.current = false;
    };
  }, []);

  const requestCode = useCallback(async (email: string) => {
    return authRequestCode(email.trim());
  }, []);

  const verifyCode = useCallback(async (email: string, code: string) => {
    const u = await authVerifyCode(email.trim(), code.trim());
    setUser(u);
    return u;
  }, []);

  const demoSignIn = useCallback(async (email: string, password: string) => {
    const u = await demoLogin(email.trim(), password);
    setUser(u);
    return u;
  }, []);

  const guestSignIn = useCallback(async () => {
    const u = await guestLogin();
    setUser(u);
    return u;
  }, []);

  const logout = useCallback(async () => {
    await authLogout();
    setUser(null);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({ user, loading, requestCode, verifyCode, demoSignIn, guestSignIn, logout }),
    [user, loading, requestCode, verifyCode, demoSignIn, guestSignIn, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

/** Access the auth context. Must be used within <AuthProvider>. */
export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth() must be used within <AuthProvider>.");
  }
  return ctx;
}
