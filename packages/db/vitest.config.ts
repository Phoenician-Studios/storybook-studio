import { defineConfig } from "vitest/config";

// Vitest needs a default export.
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // The data-access tests run on a real local D1 and R2 (Wrangler's getPlatformProxy), where each
    // query is a round trip to workerd, and the auth suites hash real passwords and PINs. Under CI
    // load that pushed whole tests past Vitest's 5 s default (SS-175). One shared, realistic limit
    // for every test and hook here, instead of per-test bumps.
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
