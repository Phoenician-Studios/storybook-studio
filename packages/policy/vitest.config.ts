import { defineConfig } from "vitest/config";

// Vitest needs a default export.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
  },
});
