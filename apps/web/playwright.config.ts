import { defineConfig, devices } from "@playwright/test";

// End-to-end tests (Playwright), run against `next dev` on a local D1 with
// synthetic data. The first flow is parental consent (SS-61). Needs
// apps/web/.dev.vars (copy .dev.vars.example and set the secrets) and network
// access to challenges.cloudflare.com for the Turnstile test keys.
//
// Playwright needs a default export for its config file.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: "http://localhost:3000",
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    // The local-only flags the specs need go in before the dev server opens the store.
    command: "node e2e/local-flags.mjs && npm run dev",
    url: "http://localhost:3000",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
