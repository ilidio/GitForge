import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    files: ["main.js", "preload.js", "git.js", "tool-path.js", "discard.js", "safe-fs.js", "terminal.js", "terminal-window.js", "terminal-window/preload.js", "navigation.js", "scripts/*.js"],
    rules: {
      "@typescript-eslint/no-require-imports": "off",
    },
  },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "warn",
      "react-hooks/set-state-in-effect": "warn",
      // Desktop Electron app rendering local resources: next/image's server-side
      // optimization pipeline is unavailable, so plain <img> is intentional.
      "@next/next/no-img-element": "off",
    }
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
