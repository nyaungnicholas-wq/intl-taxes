import { useEffect, useState } from "react";
import { Sun, Moon } from "lucide-react";

const STORAGE_KEY = "taxlens-theme";
type Theme = "light" | "dark";

function currentTheme(): Theme {
  // Bold v2 defaults to dark; only an explicit `light` class reads as light.
  if (typeof document === "undefined") return "dark";
  return document.documentElement.classList.contains("light") ? "light" : "dark";
}

function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.classList.remove("light", "dark");
  root.classList.add(theme);
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* localStorage may be unavailable; theme still applies for the session */
  }
}

/**
 * Toggles the `dark` / `light` class on <html> and persists the choice.
 * Initial class is set inline in index.html to avoid a flash (dark by default).
 */
export default function ThemeToggle({ className = "" }: { className?: string }) {
  const [theme, setTheme] = useState<Theme>(() => currentTheme());

  // Keep state in sync if the class was changed elsewhere.
  useEffect(() => {
    setTheme(currentTheme());
  }, []);

  function toggle() {
    const next: Theme = theme === "dark" ? "light" : "dark";
    applyTheme(next);
    setTheme(next);
  }

  const isDark = theme === "dark";
  return (
    <button
      type="button"
      onClick={toggle}
      aria-label={isDark ? "Switch to light theme" : "Switch to dark theme"}
      title={isDark ? "Light mode" : "Dark mode"}
      className={[
        "inline-flex h-9 w-9 items-center justify-center rounded-lg",
        "border border-app bg-surface text-app",
        "cursor-pointer transition-all duration-200",
        "hover:border-primary/60 hover:text-primary-2 hover:shadow-[0_0_18px_-6px_rgba(59,107,255,0.6)]",
        className,
      ].join(" ")}
    >
      {isDark ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
    </button>
  );
}
