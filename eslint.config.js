import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";

const httpOnly = ["express", "**/controllers/**", "**/routes/**", "**/middlewares/**", "**/app.js"];

export default defineConfig(
  { ignores: ["node_modules/**",".github/modernize/**","dist/**"] },
  js.configs.recommended,
  tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", ignoreRestSiblings: true }],
    },
  },
  {
    files: ["src/services/**/*.ts","src/agent/**/*.ts", "src/clients/**/*.ts", "src/jobs/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{ group: httpOnly, message:  "Un service, un outil ou un client ne connaît pas le HTTP." }],
      }],
    },
  },
  {
    files: ["src/repositories/**/*.ts"],
    rules: {
      "no-restricted-imports": ["error", {
        patterns: [{ group: [...httpOnly, "**/services/**"], message: "Un repository ne dépend que des types." }],
      }],
    },
  },
);