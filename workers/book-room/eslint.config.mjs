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
  // The Durable Object never queries D1 itself: it calls
  // @storybook-studio/db/access/book-room, which checks the policy layer
  // (CLAUDE.md). Its own SQLite storage (ctx.storage.sql) is the room's.
  dataAccessBoundary,
);
