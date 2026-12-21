import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// The set is for evaluation only: nothing deployed may depend on it, so it can
// never end up in the web app's or a Worker's bundle.
const root = path.resolve(import.meta.dirname, "..", "..", "..");
const workspaceDirs = ["apps", "packages", "workers"].flatMap((d) =>
  readdirSync(path.join(root, d), { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => path.join(root, d, e.name)),
);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".next", ".open-next", ".wrangler", "out", "dist"].includes(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...sourceFiles(p));
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(e.name)) out.push(p);
  }
  return out;
}

describe("isolation", () => {
  it("no other workspace depends on @storybook-studio/sketch-set", () => {
    for (const dir of workspaceDirs) {
      if (dir.endsWith(path.join("packages", "sketch-set"))) continue;
      let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
      try {
        pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as typeof pkg;
      } catch {
        continue;
      }
      expect({ ...pkg.dependencies, ...pkg.devDependencies }, dir).not.toHaveProperty("@storybook-studio/sketch-set");
    }
  });

  it("no app, Worker or other package imports it", { timeout: 60_000 }, () => {
    for (const dir of workspaceDirs) {
      if (dir.endsWith(path.join("packages", "sketch-set"))) continue;
      for (const file of sourceFiles(dir)) {
        expect(readFileSync(file, "utf8").includes("sketch-set"), file).toBe(false);
      }
    }
  });
});
