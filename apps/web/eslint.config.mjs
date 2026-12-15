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
  // @storybook-studio/db/access, which goes through the policy layer. The
  // app's bindings module (lib/bindings.ts) is the one file that may read the
  // Cloudflare bindings, only to hand them to the data-access modules; it still
  // can't import the schema or Drizzle.
  dataAccessBoundary,
  {
    files: ["lib/bindings.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "@storybook-studio/db/schema", message: "Use @storybook-studio/db/access (CLAUDE.md)." }],
          patterns: [{ group: ["drizzle-orm", "drizzle-orm/*"], message: "Use @storybook-studio/db/access (CLAUDE.md)." }],
        },
      ],
    },
  },
  globalIgnores([
    // The Worker entry imports the OpenNext build output, which exists only after build:worker.
    "worker.ts",
    ".next/**",
    ".open-next/**",
    ".wrangler/**",
    "out/**",
    "next-env.d.ts",
    "cloudflare-env.d.ts",
  ]),
]);
