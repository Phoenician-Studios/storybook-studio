import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";
import { dataAccessBoundary } from "@storybook-studio/policy/eslint";

// ESLint flat config needs a default export.
export default defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": "allow-with-description", minimumDescriptionLength: 10 },
      ],
    },
  },
  // No D1, R2 or Drizzle in pages, route handlers or server actions: they call
  // @storybook-studio/db/access, which goes through the policy layer. When the
  // app's bindings module lands (SS-29/SS-32), give that one file an override.
  dataAccessBoundary,
  globalIgnores([
    ".next/**",
    ".open-next/**",
    ".wrangler/**",
    "out/**",
    "next-env.d.ts",
    "cloudflare-env.d.ts",
  ]),
]);
