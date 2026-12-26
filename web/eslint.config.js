import js from "@eslint/js";
import tseslint from "typescript-eslint";

// e2e scripts run page functions through puppeteer's evaluate, so browser names appear there
const browserInPage = { window: "readonly", document: "readonly", localStorage: "readonly", devicePixelRatio: "readonly", getComputedStyle: "readonly", Image: "readonly", File: "readonly", DataTransfer: "readonly", DragEvent: "readonly", innerWidth: "readonly", innerHeight: "readonly", XMLHttpRequest: "readonly", sessionStorage: "readonly", location: "readonly", performance: "readonly", DOMMatrix: "readonly", MutationObserver: "readonly" };
const node = { console: "readonly", process: "readonly", Buffer: "readonly", URL: "readonly", setTimeout: "readonly", fetch: "readonly", AbortController: "readonly", WritableStream: "readonly" };

export default tseslint.config(
  { ignores: ["dist/"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  { files: ["e2e/**/*.mjs"], languageOptions: { globals: { ...node, ...browserInPage } } },
);
