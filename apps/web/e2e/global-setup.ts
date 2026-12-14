import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";

// Before the E2E run: check the local secrets exist and apply every migration
// to the local D1 that `next dev` uses (apps/web/.wrangler, gitignored). Never
// a remote database: no --remote, no --env.
export default function globalSetup(): void {
  const appDir = join(__dirname, "..");
  if (!existsSync(join(appDir, ".dev.vars"))) {
    throw new Error("apps/web/.dev.vars is missing: copy .dev.vars.example and set the secrets (docs/consent.md).");
  }
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "DB", "--local"], {
    cwd: appDir,
    stdio: "inherit",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false" },
  });
}
