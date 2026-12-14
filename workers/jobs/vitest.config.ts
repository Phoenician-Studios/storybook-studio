import { defineConfig } from "vitest/config";

// Vitest needs a default export.
// Unit tests live in test/; authorization tests for handlers that touch data
// sit next to the handler (src/handlers/<name>.authz.test.ts, SS-28 check).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts", "src/**/*.test.ts"],
  },
});
