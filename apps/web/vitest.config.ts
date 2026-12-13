import path from "node:path";
import { defineConfig } from "vitest/config";

// Vitest needs a default export.
// Route authorization tests live next to the route they test
// (app/**/<name>.authz.test.ts); the coverage check requires them (SS-28).
export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname) },
  },
  test: {
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", ".next/**", ".open-next/**", ".wrangler/**"],
    passWithNoTests: true,
  },
});
