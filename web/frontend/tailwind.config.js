/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      colors: {
        // Brand — electric indigo-blue (Bold v2)
        primary: {
          DEFAULT: "#3B6BFF",
          2: "#6E94FF",
        },
        accent: "#F59E0B",

        // Status — vivid on the deep darks
        verified: "#22C55E",
        warn: "#F59E0B",
        danger: "#EF4444",

        // Surfaces / text — light + dark (CSS-var driven for runtime theming)
        bg: "var(--bg)",
        surface: "var(--surface)",
        text: "var(--text)",
        muted: "var(--muted)",
        border: "var(--border)",

        // Explicit light/dark palettes (for direct use when needed)
        light: {
          bg: "#F6F8FC",
          surface: "#FFFFFF",
          text: "#0B1220",
          muted: "#566077",
          border: "#E3E9F2",
        },
        dark: {
          bg: "#06080F",
          "bg-2": "#0A0E1A",
          surface: "#0E1422",
          "surface-2": "#131A2C",
          text: "#EAF0FB",
          muted: "#8A97B1",
          faint: "#5A678A",
          border: "#1B2334",
          hairline: "#222C42",
        },

        // Source family chips (brand accents)
        family: {
          pwc: "#D04A02",
          ey: "#FFE600",
          oecd: "#0F4C81",
          imf: "#1F6FB2",
          worldbank: "#002244",
          deloitte: "#86BC25",
        },
      },
      fontFamily: {
        // Display / headings — dramatic high-contrast serif
        serif: ["Fraunces", "EB Garamond", "Georgia", "serif"],
        // Body / UI — crisp for dense data
        sans: ["Inter", "system-ui", "-apple-system", "sans-serif"],
        // Figures / code — rates, values, tokens
        mono: ["JetBrains Mono", "ui-monospace", "SFMono-Regular", "monospace"],
      },
      transitionDuration: {
        200: "200ms",
      },
      boxShadow: {
        glow: "0 0 0 1px rgba(34,197,94,0.35), 0 0 28px -4px rgba(34,197,94,0.45)",
      },
    },
  },
  plugins: [],
};
