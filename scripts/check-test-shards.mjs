// SS-197: CI splits `npm test` and `npm run test:authz` across several jobs
// with Vitest's --shard. A shard can get no test files from a small workspace,
// so the shards run with --passWithNoTests. That flag would also let a
// workspace whose test files all went missing (a broken include or filter)
// pass, which an unsharded `vitest run` doesn't. This check closes that gap:
// for every workspace script CI shards, `vitest list` must find at least one
// test file, and the script must be a plain `vitest run`, so the --shard flag
// CI appends reaches Vitest.
//
// Run from the repo root: npm run check:test-shards

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const shardedScripts = ["test", "test:authz"];
const root = process.cwd();

const workspaces = JSON.parse(execFileSync("npm", ["query", ".workspace", "--json"], { encoding: "utf8" })).map((w) => w.location);
if (workspaces.length === 0) {
  console.error("check-test-shards: npm found no workspaces");
  process.exit(1);
}

const failures = [];
let checked = 0;

for (const location of workspaces) {
  const dir = path.join(root, location);
  const scripts = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).scripts ?? {};
  for (const name of shardedScripts) {
    const script = scripts[name];
    if (script === undefined) continue;
    const words = script.trim().split(/\s+/);
    if (words[0] !== "vitest" || words[1] !== "run") {
      failures.push(`${location}: "${name}" is not a plain \`vitest run\` (${script}), so CI's --shard would not reach Vitest`);
      continue;
    }
    const rest = words.slice(2);
    // A script that already passes with no tests keeps that behavior.
    if (rest.includes("--passWithNoTests")) continue;
    const filters = rest.filter((w) => !w.startsWith("-")).map((w) => w.replace(/^["']|["']$/g, ""));
    const out = execFileSync("npx", ["vitest", "list", ...filters, "--filesOnly", "--json"], {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const files = JSON.parse(out);
    checked++;
    if (!Array.isArray(files) || files.length === 0) {
      failures.push(`${location}: "${name}" (${script}) finds no test files`);
    } else {
      console.log(`${location} ${name}: ${files.length} test files`);
    }
  }
}

if (failures.length > 0) {
  for (const f of failures) console.error(`check-test-shards: ${f}`);
  process.exit(1);
}
console.log(`check-test-shards: ${checked} sharded test scripts each find test files`);
