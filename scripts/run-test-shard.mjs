// SS-197: runs one shard of a workspace test script in every workspace that
// has it, the way `npm run <script> --workspaces --if-present` does, with
// Vitest's --shard added. CI uses it to split `npm test` and the workspace
// half of `npm run test:authz` across parallel jobs; each test file runs in
// exactly one shard.
//
// A small workspace can get no test file in a shard, so --passWithNoTests is
// added too (once: Vitest refuses it twice, and a script may already have it).
// `npm run check:test-shards` fails if a workspace's tests go missing
// altogether, which that flag would otherwise hide.
//
// Usage (from the repo root): node scripts/run-test-shard.mjs <script> <index>/<count>

import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

const [script, shard] = process.argv.slice(2);
if (!script || !/^[1-9]\d*\/[1-9]\d*$/.test(shard ?? "")) {
  console.error("usage: node scripts/run-test-shard.mjs <script> <index>/<count>");
  process.exit(2);
}
const [index, count] = shard.split("/").map(Number);
if (index > count) {
  console.error(`run-test-shard: shard ${shard} is out of range`);
  process.exit(2);
}

const root = process.cwd();
const workspaces = JSON.parse(execFileSync("npm", ["query", ".workspace", "--json"], { encoding: "utf8" })).map((w) => w.location);

const failed = [];
let ran = 0;
for (const location of workspaces) {
  const command = JSON.parse(readFileSync(path.join(root, location, "package.json"), "utf8")).scripts?.[script];
  if (command === undefined) continue;
  const extra = [`--shard=${shard}`];
  if (!command.split(/\s+/).includes("--passWithNoTests")) extra.push("--passWithNoTests");
  ran++;
  const result = spawnSync("npm", ["run", script, "--workspace", location, "--", ...extra], { stdio: "inherit" });
  if (result.status !== 0) failed.push(location);
}

if (ran === 0) {
  console.error(`run-test-shard: no workspace has a "${script}" script`);
  process.exit(1);
}
if (failed.length > 0) {
  console.error(`run-test-shard: "${script}" shard ${shard} failed in ${failed.join(", ")}`);
  process.exit(1);
}
console.log(`run-test-shard: "${script}" shard ${shard} passed in ${ran} workspaces`);
