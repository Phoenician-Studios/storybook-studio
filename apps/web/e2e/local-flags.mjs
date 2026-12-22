// Turns on the feature flags the E2E specs need, in this machine's own flag
// store (apps/web/.wrangler, gitignored), which is empty otherwise, so every
// flag is off (docs/feature-flags.md). Playwright's web server command runs it
// just before `next dev`: Wrangler refuses it while a dev session is open.
// `--local` on every call: never a real Flagship app.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const flagsOn = ["family-share-links"];

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..");
const appId = /"binding": "FLAGS", "app_id": "([0-9a-f-]{36})"/.exec(readFileSync(join(appDir, "wrangler.jsonc"), "utf8"))?.[1];
if (appId === undefined) throw new Error("apps/web/wrangler.jsonc has no FLAGS binding");

// A dev server that was killed (as Playwright does at the end of a run) leaves
// its session record behind for some minutes, and Wrangler would refuse the
// next run. This script runs only when no dev server answers, so it looks at
// an empty registry of its own.
const registry = mkdtempSync(join(tmpdir(), "e2e-wrangler-registry-"));

const flags = (...args) =>
  execFileSync("npx", ["wrangler", "flagship", "flags", ...args, "--local"], {
    cwd: appDir,
    stdio: "pipe",
    env: { ...process.env, CI: "true", WRANGLER_SEND_METRICS: "false", WRANGLER_REGISTRY_PATH: registry },
  });

for (const flag of flagsOn) {
  try {
    flags("get", appId, flag);
  } catch {
    // Not in the store yet.
    flags("create", appId, flag, "-V", "on=true", "-V", "off=false", "--default", "on");
  }
}
rmSync(registry, { recursive: true, force: true });
