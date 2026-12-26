import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
    },
  },
  {
    // e2e scripts run code both in Node and inside pages (page.evaluate), so browser and Node globals mix
    files: ["e2e/**/*.mjs", "scripts/**/*.mjs", "*.mjs"],
    rules: { "no-undef": "off", "@typescript-eslint/no-require-imports": "off" },
  },
);
