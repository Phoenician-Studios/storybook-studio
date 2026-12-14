import tseslint from "typescript-eslint";
import { dataAccessBoundary } from "@storybook-studio/policy/eslint";

// ESLint flat config needs a default export.
export default tseslint.config(
  { ignores: ["node_modules/**", ".wrangler/**"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": "allow-with-description", minimumDescriptionLength: 10 },
      ],
    },
  },
  // Queue consumers and cron handlers never query D1 or R2 themselves: they
  // call @storybook-studio/db/access, which checks the policy layer (CLAUDE.md).
  dataAccessBoundary,
);
