import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkRepo,
  dataAccessFunctions,
  findRouteModules,
  findWorkerEntryModules,
  hasUseServerDirective,
  importSpecifiers,
} from "../scripts/check-authz-coverage.mjs";

// Tests for the authorization coverage check that CI runs (SS-28): a route
// or data-access function without an authorization test fails the build.

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

let root = "";

function write(file: string, content: string): void {
  const full = path.join(root, file);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content);
}

/** A tiny repo: one Next.js app and a db package with one data-access function. */
function scaffold(): void {
  root = mkdtempSync(path.join(tmpdir(), "authz-coverage-"));
  write("apps/web/package.json", "{}");
  write("apps/web/app/layout.tsx", "export default function L() { return null; }\n");
  write("apps/web/authz-exempt.json", JSON.stringify({ "app/layout.tsx": "Static root layout, no data" }));
  write("packages/db/src/access/index.ts", 'export { getBook, type BookView } from "./books";\n');
  write("packages/db/src/access/books.ts", "export type BookView = {};\nexport async function getBook() {}\n");
  write("packages/db/test/access/books.authz.test.ts", 'it("x", async () => { await getBook(); });\n');
}

afterEach(() => {
  if (root !== "") rmSync(root, { recursive: true, force: true });
  root = "";
});

const realTest = 'import { GET } from "./route";\nimport { it } from "vitest";\nit("denies other families", () => { void GET; });\n';

describe("authorization coverage check", () => {
  it("passes on this repo", () => {
    expect(checkRepo(repoRoot).errors).toEqual([]);
  });

  it("passes a scaffold where every route is tested or exempt", () => {
    scaffold();
    write("apps/web/app/api/books/route.ts", "export async function GET() {}\n");
    write("apps/web/app/api/books/route.authz.test.ts", realTest);
    expect(checkRepo(root).errors).toEqual([]);
  });

  it("fails a new route handler without an authorization test", () => {
    scaffold();
    write("apps/web/app/api/books/route.ts", "export async function GET() {}\n");
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("apps/web/app/api/books/route.ts: route without an authorization test")]);
  });

  it("fails a new page without an authorization test", () => {
    scaffold();
    write("apps/web/app/(parent)/books/page.tsx", "export default function P() { return null; }\n");
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("app/(parent)/books/page.tsx: route without")]);
  });

  it("fails a server action module without an authorization test", () => {
    scaffold();
    write("apps/web/lib/actions.ts", '// Server actions\n"use server";\nexport async function save() {}\n');
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("apps/web/lib/actions.ts: route without")]);
  });

  it("fails middleware without an authorization test", () => {
    scaffold();
    write("apps/web/middleware.ts", "export function middleware() {}\n");
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("apps/web/middleware.ts: route without")]);
  });

  it("rejects a placeholder test that doesn't import the route or has no test", () => {
    scaffold();
    write("apps/web/app/api/books/route.ts", "export async function GET() {}\n");
    write("apps/web/app/api/books/route.authz.test.ts", 'import { it } from "vitest";\nit("todo", () => {});\n');
    write("apps/web/app/api/pages/route.ts", "export async function GET() {}\n");
    write("apps/web/app/api/pages/route.authz.test.ts", 'import { GET } from "./route";\nvoid GET;\n');
    expect(checkRepo(root).errors).toEqual([
      expect.stringContaining("books/route.authz.test.ts: must import ./route"),
      expect.stringContaining("pages/route.authz.test.ts: must import ./route"),
    ]);
  });

  it("fails an exempt route that reaches the data layer, even through the app's own modules", () => {
    scaffold();
    write("apps/web/app/page.tsx", 'import { books } from "@/lib/books";\nexport default function P() { return books; }\n');
    write("apps/web/lib/books.ts", 'export { getBook as books } from "./inner";\n');
    write("apps/web/lib/inner.ts", 'export { getBook } from "@storybook-studio/db/access";\n');
    write(
      "apps/web/authz-exempt.json",
      JSON.stringify({ "app/layout.tsx": "Static root layout, no data", "app/page.tsx": "Static page, no data at all" }),
    );
    expect(checkRepo(root).errors).toEqual([
      expect.stringContaining("app/page.tsx: exempt in authz-exempt.json but reaches @storybook-studio/db (app/page.tsx -> lib/books.ts -> lib/inner.ts -> @storybook-studio/db/access)"),
    ]);
  });

  it("fails stale exemptions and exemptions without a reason", () => {
    scaffold();
    write(
      "apps/web/authz-exempt.json",
      JSON.stringify({ "$comment": "ignored", "app/layout.tsx": "short", "app/gone/page.tsx": "Removed page that is still listed" }),
    );
    expect(checkRepo(root).errors).toEqual([
      expect.stringContaining('"app/layout.tsx" needs a reason'),
      expect.stringContaining("app/layout.tsx: route without"),
      expect.stringContaining('"app/gone/page.tsx" is not a route module'),
    ]);
  });

  it("fails a worker queue or cron handler without an authorization test", () => {
    scaffold();
    write("workers/jobs/package.json", "{}");
    write("workers/jobs/wrangler.jsonc", '{ "main": "src/worker.ts" }');
    write("workers/jobs/src/worker.ts", 'export { handle } from "./handlers/print";\n');
    write("workers/jobs/src/handlers/print.ts", "export async function handle() {}\n");
    write("workers/jobs/authz-exempt.json", JSON.stringify({ "src/worker.ts": "Worker entry, routes batches only" }));
    expect(checkRepo(root).errors).toEqual([
      expect.stringContaining("workers/jobs/src/handlers/print.ts: worker entry point without an authorization test"),
    ]);
  });

  it("passes a worker handler with a colocated authorization test", () => {
    scaffold();
    write("workers/jobs/package.json", "{}");
    write("workers/jobs/src/index.ts", "export default {};\n");
    write("workers/jobs/src/handlers/print.ts", "export async function handle() {}\n");
    write("workers/jobs/src/handlers/print.authz.test.ts", 'import { handle } from "./print";\nimport { it } from "vitest";\nit("denies other families", () => { void handle; });\n');
    write("workers/jobs/authz-exempt.json", JSON.stringify({ "src/index.ts": "Worker entry, routes batches only" }));
    expect(checkRepo(root).errors).toEqual([]);
  });

  it("fails an exempt worker handler that reaches the data layer", () => {
    scaffold();
    write("workers/jobs/package.json", "{}");
    write("workers/jobs/src/index.ts", "export default {};\n");
    write("workers/jobs/src/handlers/retention.ts", 'import { purge } from "../purge";\nexport const run = purge;\n');
    write("workers/jobs/src/purge.ts", 'export { deleteBook as purge } from "@storybook-studio/db/access";\n');
    write(
      "workers/jobs/authz-exempt.json",
      JSON.stringify({ "src/index.ts": "Worker entry, routes batches only", "src/handlers/retention.ts": "Claims to touch no data at all" }),
    );
    expect(checkRepo(root).errors).toEqual([
      expect.stringContaining("workers/jobs/src/handlers/retention.ts: exempt in authz-exempt.json but reaches @storybook-studio/db (src/handlers/retention.ts -> src/purge.ts -> @storybook-studio/db/access)"),
    ]);
  });

  it("fails a data-access function no authorization test calls", () => {
    scaffold();
    write("packages/db/src/access/index.ts", 'export { getBook, deleteBook, type BookView } from "./books";\n');
    write(
      "packages/db/src/access/books.ts",
      "export type BookView = {};\nexport async function getBook() {}\nexport async function deleteBook() {}\n",
    );
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("deleteBook() has no authorization test")]);
  });

  it("checks every ./access subpath packages/db exports, not only the main index (SS-121)", () => {
    scaffold();
    write("packages/db/package.json", JSON.stringify({ exports: { "./access": "./src/access/index.ts", "./access/room": "./src/access/room/index.ts", "./schema": "./src/schema/index.ts" } }));
    write("packages/db/src/access/room/index.ts", 'export { openRoom } from "./open";\n');
    write("packages/db/src/access/room/open.ts", "export async function openRoom() {}\n");
    expect(dataAccessFunctions(path.join(root, "packages/db"))).toEqual(["getBook", "openRoom"]);
    expect(checkRepo(root).errors).toEqual([expect.stringContaining("openRoom() has no authorization test")]);
    write("packages/db/test/access/room.authz.test.ts", 'it("x", async () => { await openRoom(); });\n');
    expect(checkRepo(root).errors).toEqual([]);
  });
});

describe("parsing helpers", () => {
  it("finds the use server directive only at the top of a module", () => {
    expect(hasUseServerDirective('"use server";\nexport async function a() {}')).toBe(true);
    expect(hasUseServerDirective("/* actions */\n// more\n'use server'\n")).toBe(true);
    expect(hasUseServerDirective('export async function a() {\n  "use server";\n}')).toBe(false);
    expect(hasUseServerDirective('"use client";\n')).toBe(false);
  });

  it("reads static, re-export, dynamic and require specifiers", () => {
    const source = [
      'import a from "./a";',
      'import type { B } from "./b";',
      'import "./side-effect";',
      'export { c } from "./c";',
      'export * from "./d";',
      'const e = await import("./e");',
      'const f = require("./f");',
      "import {\n  g,\n  h,\n} from '@storybook-studio/db/access';",
    ].join("\n");
    expect(importSpecifiers(source).sort()).toEqual(
      ["./a", "./b", "./side-effect", "./c", "./d", "./e", "./f", "@storybook-studio/db/access"].sort(),
    );
  });

  it("lists this repo's routes and data-access functions", () => {
    const web = path.join(repoRoot, "apps", "web");
    expect(findRouteModules(web).map((f) => path.relative(web, f).split(path.sep).join("/"))).toContain(
      "app/(parent)/family/page.tsx",
    );
    expect(dataAccessFunctions(path.join(repoRoot, "packages", "db"))).toEqual(
      expect.arrayContaining(["getBook", "listPages", "createChildProfile"]),
    );
    expect(dataAccessFunctions(path.join(repoRoot, "packages", "db"))).not.toContain("createDatabase");
    const jobs = path.join(repoRoot, "workers", "jobs");
    expect(findWorkerEntryModules(jobs).map((f) => path.relative(jobs, f).split(path.sep).join("/"))).toEqual(
      expect.arrayContaining(["src/index.ts", "src/handlers/dead-letter.ts", "src/handlers/retention-cron.ts"]),
    );
  });
});
