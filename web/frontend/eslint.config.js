// -----------------------------------------------------------------------------
// TaxLens frontend — ESLint flat config (ESLint 9 / React 18 / TypeScript 5.6).
//
// Lints the app source with the TypeScript-ESLint recommended rules plus the
// React Hooks and JSX a11y plugins. Kept deliberately lean so it flags real
// problems (hook-dependency bugs, unused vars, accessibility gaps) without
// churning the existing, well-formed codebase.
// -----------------------------------------------------------------------------

import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";

export default tseslint.config(
  // Never lint build output, deps, or config noise.
  { ignores: ["dist", "node_modules", "**/*.config.js", "**/*.config.ts"] },

  // Application source.
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: {
      "react-hooks": reactHooks,
      "jsx-a11y": jsxA11y,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      // Allow intentionally-unused args/vars when prefixed with an underscore.
      "@typescript-eslint/no-unused-vars": [
        "warn",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
);
