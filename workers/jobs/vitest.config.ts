import { defineConfig } from "vitest/config";

// Vitest needs a default export.
// Unit tests live in test/; authorization tests for handlers that touch data
// sit next to the handler (src/handlers/<name>.authz.test.ts, SS-28 check).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
    // The handler tests run on a real local D1 and R2, like packages/db's (SS-175): whole job runs
    // take around 4 s, so load alone pushed them past Vitest's 5 s default. The same limits as there.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
