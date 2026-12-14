#!/usr/bin/env node
// Authorization coverage check (SS-28). Fails CI when:
//
// 1. A route in a Next.js app (apps/*) has no authorization test. Routes are
//    the App Router files that run on the server for a request (page, layout,
//    template, default, not-found, route), middleware/proxy, and every module
//    with a top-level "use server" directive (server actions). Each needs a
//    colocated `<name>.authz.test.ts(x)` that imports it and has at least one
//    test, or an entry in the app's `authz-exempt.json` with a reason. An
//    exempt route may not reach `@storybook-studio/db`, directly or through
//    the app's own modules: once it touches data, it needs a test.
// 2. An entry point of a Worker in workers/* has no authorization test. Entry
//    points are the Worker's main module (wrangler "main", default
//    src/index.ts) and every module under src/handlers/ (queue consumers, cron
//    and Durable Object handlers). Same rule as routes: a colocated
//    `<name>.authz.test.ts`, or an entry in the worker's `authz-exempt.json`
//    that never reaches `@storybook-studio/db`.
// 3. A public data-access function in packages/db (exported from
//    src/access/index.ts) isn't called in any packages/db/test/access/*.authz.test.ts.
//
// Run from the repo root: `npm run check:authz-coverage`. No dependencies.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** App Router file names that run on the server for a request. */
export const routeFileNames = ["page", "layout", "template", "default", "not-found", "route"];
/** Request interceptors at the app root (or src/). */
export const rootInterceptorNames = ["middleware", "proxy"];

const sourceExtensions = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const skipDirs = new Set(["node_modules", ".next", ".open-next", ".wrangler", "out", "dist", "coverage"]);
const exemptFileName = "authz-exempt.json";
const dataPackage = "@storybook-studio/db";

/** @param {string} file */
function toPosix(file) {
  return file.split(path.sep).join("/");
}

/** @param {string} file */
function isSource(file) {
  return sourceExtensions.includes(path.extname(file));
}

/** @param {string} file */
function isTestFile(file) {
  return /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);
}

/**
 * All files under `dir`, skipping build output, dependencies and dot-directories.
 * @param {string} dir
 * @returns {string[]}
 */
export function listFiles(dir) {
  if (!existsSync(dir)) return [];
  /** @type {string[]} */
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (skipDirs.has(entry.name) || entry.name.startsWith(".")) continue;
      out.push(...listFiles(path.join(dir, entry.name)));
    } else if (entry.isFile()) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/**
 * True if the module starts with a "use server" directive (after comments).
 * @param {string} source
 */
export function hasUseServerDirective(source) {
  const stripped = source.replace(/^(?:\s+|\/\/[^\n]*\n?|\/\*[\s\S]*?\*\/)*/, "");
  return /^["']use server["']/.test(stripped);
}

/** @param {string} file */
function baseName(file) {
  return path.basename(file, path.extname(file));
}

/**
 * The server-side route modules of a Next.js app.
 * @param {string} appRoot absolute path of the app package (e.g. apps/web)
 * @returns {string[]} absolute paths
 */
export function findRouteModules(appRoot) {
  const found = new Set();
  for (const file of listFiles(path.join(appRoot, "app"))) {
    if (isSource(file) && !isTestFile(file) && routeFileNames.includes(baseName(file))) found.add(file);
  }
  for (const dir of [appRoot, path.join(appRoot, "src")]) {
    if (!existsSync(dir)) continue;
    for (const entry of readdirSync(dir)) {
      const file = path.join(dir, entry);
      if (isSource(file) && rootInterceptorNames.includes(baseName(file)) && statSync(file).isFile()) found.add(file);
    }
  }
  for (const file of listFiles(appRoot)) {
    if (!isSource(file) || isTestFile(file)) continue;
    if (hasUseServerDirective(readFileSync(file, "utf8"))) found.add(file);
  }
  return [...found].sort();
}

/**
 * The Worker's main module, from wrangler.jsonc / wrangler.json ("main"), or
 * src/index.ts when there is no config.
 * @param {string} workerRoot
 */
export function workerMainModule(workerRoot) {
  for (const name of ["wrangler.jsonc", "wrangler.json"]) {
    const file = path.join(workerRoot, name);
    if (!existsSync(file)) continue;
    const match = /"main"\s*:\s*"([^"]+)"/.exec(readFileSync(file, "utf8"));
    if (match?.[1] !== undefined) return path.join(workerRoot, match[1]);
  }
  return path.join(workerRoot, "src", "index.ts");
}

/**
 * The entry points of a Worker package (workers/*): its main module and every
 * module under src/handlers/.
 * @param {string} workerRoot absolute path of the worker package
 * @returns {string[]} absolute paths
 */
export function findWorkerEntryModules(workerRoot) {
  const found = new Set();
  const main = workerMainModule(workerRoot);
  if (existsSync(main) && isSource(main)) found.add(main);
  for (const file of listFiles(path.join(workerRoot, "src", "handlers"))) {
    if (isSource(file) && !isTestFile(file) && !file.endsWith(".d.ts")) found.add(file);
  }
  return [...found].sort();
}

/**
 * The colocated authorization test for a route module, if it exists.
 * @param {string} file
 */
export function authzTestFor(file) {
  const dir = path.dirname(file);
  const base = baseName(file);
  for (const ext of [".ts", ".tsx"]) {
    const candidate = path.join(dir, `${base}.authz.test${ext}`);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * A test file counts only if it imports the module next to it and has a test.
 * @param {string} testFile
 * @param {string} moduleFile
 */
export function testExercisesModule(testFile, moduleFile) {
  const source = readFileSync(testFile, "utf8");
  const spec = `\\./${escapeRegExp(baseName(moduleFile))}(?:\\.[cm]?[jt]sx?)?`;
  const imports = new RegExp(`(?:from\\s*|import\\s*\\(\\s*|import\\s+)["']${spec}["']`).test(source);
  const hasTest = /\b(?:it|test)(?:\.each\([^)]*\))?\s*\(/.test(source);
  return imports && hasTest;
}

/**
 * Module specifiers a source file imports or re-exports.
 * @param {string} source
 * @returns {string[]}
 */
export function importSpecifiers(source) {
  const specs = [];
  const patterns = [
    /\b(?:import|export)\s+(?:type\s+)?(?:[^'"`;]*?\s+from\s+)?["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) if (match[1] !== undefined) specs.push(match[1]);
  }
  return specs;
}

/**
 * Resolve a relative or `@/` specifier to a file in the app, or null.
 * @param {string} spec
 * @param {string} fromFile
 * @param {string} appRoot
 */
function resolveLocal(spec, fromFile, appRoot) {
  let base;
  if (spec.startsWith("./") || spec.startsWith("../")) base = path.resolve(path.dirname(fromFile), spec);
  else if (spec.startsWith("@/")) base = path.join(appRoot, spec.slice(2));
  else return null;
  const candidates = [base, ...sourceExtensions.map((e) => base + e), ...sourceExtensions.map((e) => path.join(base, `index${e}`))];
  // `./x.js` written for a `./x.ts` file.
  const ext = path.extname(base);
  if (ext) {
    const stem = base.slice(0, -ext.length);
    candidates.push(...sourceExtensions.map((e) => stem + e));
  }
  return candidates.find((c) => existsSync(c) && statSync(c).isFile() && isSource(c)) ?? null;
}

/**
 * The first import chain from `file` to `@storybook-studio/db`, following the
 * app's own modules, or null if it never reaches it.
 * @param {string} file
 * @param {string} appRoot
 * @param {Set<string>} [seen]
 * @returns {string[] | null}
 */
export function dataImportChain(file, appRoot, seen = new Set()) {
  if (seen.has(file)) return null;
  seen.add(file);
  const source = readFileSync(file, "utf8");
  for (const spec of importSpecifiers(source)) {
    if (spec === dataPackage || spec.startsWith(`${dataPackage}/`)) return [toPosix(path.relative(appRoot, file)), spec];
    const next = resolveLocal(spec, file, appRoot);
    if (next === null) continue;
    const chain = dataImportChain(next, appRoot, seen);
    if (chain !== null) return [toPosix(path.relative(appRoot, file)), ...chain];
  }
  return null;
}

/**
 * @param {string} appRoot
 * @returns {{ exemptions: Record<string, string>, errors: string[] }}
 */
function readExemptions(appRoot) {
  const file = path.join(appRoot, exemptFileName);
  if (!existsSync(file)) return { exemptions: {}, errors: [] };
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    return { exemptions: {}, errors: [`${exemptFileName}: not valid JSON (${String(error)})`] };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { exemptions: {}, errors: [`${exemptFileName}: must be an object of { "path": "reason" }`] };
  }
  /** @type {Record<string, string>} */
  const exemptions = {};
  const errors = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (key.startsWith("$")) continue; // "$comment" and the like
    if (typeof value !== "string" || value.trim().length < 10) {
      errors.push(`${exemptFileName}: "${key}" needs a reason (at least 10 characters)`);
      continue;
    }
    exemptions[key] = value;
  }
  return { exemptions, errors };
}

/**
 * Check one Next.js app (route modules) or Worker (entry points). Errors are
 * relative to the repo root.
 * @param {string} repoRoot
 * @param {string} appRoot
 * @param {{ findModules: (root: string) => string[], kind: string }} [options]
 * @returns {{ errors: string[], routes: number, tested: number, exempt: number }}
 */
export function checkApp(repoRoot, appRoot, options = { findModules: findRouteModules, kind: "route" }) {
  const { findModules, kind } = options;
  const rel = (/** @type {string} */ f) => toPosix(path.relative(repoRoot, f));
  const appRel = (/** @type {string} */ f) => toPosix(path.relative(appRoot, f));
  const { exemptions, errors: exemptErrors } = readExemptions(appRoot);
  const errors = exemptErrors.map((e) => `${rel(appRoot)}/${e}`);
  const routes = findModules(appRoot);
  let tested = 0;
  let exempt = 0;

  for (const file of routes) {
    const key = appRel(file);
    const test = authzTestFor(file);
    if (test !== null) {
      if (testExercisesModule(test, file)) {
        tested += 1;
      } else {
        errors.push(`${rel(test)}: must import ./${path.basename(file, path.extname(file))} and contain at least one test`);
      }
      continue;
    }
    if (Object.hasOwn(exemptions, key)) {
      const chain = dataImportChain(file, appRoot);
      if (chain !== null) {
        errors.push(
          `${rel(file)}: exempt in ${exemptFileName} but reaches ${dataPackage} (${chain.join(" -> ")}). Add ${path.basename(file, path.extname(file))}.authz.test.ts and remove the exemption`,
        );
      } else {
        exempt += 1;
      }
      continue;
    }
    errors.push(
      `${rel(file)}: ${kind} without an authorization test. Add ${path.basename(file, path.extname(file))}.authz.test.ts next to it (allowed, denied and cross-family cases), or exempt it in ${rel(appRoot)}/${exemptFileName} if it never touches family data`,
    );
  }

  const routeKeys = new Set(routes.map(appRel));
  for (const key of Object.keys(exemptions)) {
    if (!routeKeys.has(key)) errors.push(`${rel(appRoot)}/${exemptFileName}: "${key}" is not a ${kind} module (stale entry?)`);
  }
  return { errors, routes: routes.length, tested, exempt };
}

/**
 * The public data-access entry points: src/access/index.ts and every other
 * `./access...` subpath in packages/db's package.json `exports` (for example
 * the live editing room's, SS-121).
 * @param {string} dbRoot
 * @returns {string[]} absolute paths
 */
export function dataAccessIndexes(dbRoot) {
  const found = new Set([path.join(dbRoot, "src", "access", "index.ts")]);
  const manifest = path.join(dbRoot, "package.json");
  if (existsSync(manifest)) {
    const exportsField = JSON.parse(readFileSync(manifest, "utf8")).exports ?? {};
    for (const [key, target] of Object.entries(exportsField)) {
      if ((key === "./access" || key.startsWith("./access/")) && typeof target === "string") found.add(path.join(dbRoot, target));
    }
  }
  return [...found].filter((file) => existsSync(file)).sort();
}

/**
 * Public data-access functions: async functions re-exported from the data-access entry points (`dataAccessIndexes`).
 * @param {string} dbRoot
 * @returns {string[]}
 */
export function dataAccessFunctions(dbRoot) {
  const names = [];
  for (const index of dataAccessIndexes(dbRoot)) names.push(...indexFunctions(dbRoot, index));
  return [...new Set(names)].sort();
}

/**
 * @param {string} dbRoot
 * @param {string} index
 * @returns {string[]}
 */
function indexFunctions(dbRoot, index) {
  const names = [];
  for (const match of readFileSync(index, "utf8").matchAll(/export\s*\{([^}]*)\}\s*from\s*["']\.\/([^"']+)["']/g)) {
    const [, list = "", mod = ""] = match;
    const file = resolveLocal(`./${mod}`, index, dbRoot);
    if (file === null) continue;
    const source = readFileSync(file, "utf8");
    for (const raw of list.split(",")) {
      const part = raw.trim();
      if (part === "" || part.startsWith("type ")) continue;
      const [local = "", exported = local] = part.split(/\s+as\s+/).map((s) => s.trim());
      if (new RegExp(`export\\s+async\\s+function\\s+${escapeRegExp(local)}\\b`).test(source)) names.push(exported);
    }
  }
  return names;
}

/**
 * @param {string} repoRoot
 * @returns {{ errors: string[], functions: number }}
 */
export function checkDataAccess(repoRoot) {
  const dbRoot = path.join(repoRoot, "packages", "db");
  const functions = dataAccessFunctions(dbRoot);
  const tests = listFiles(path.join(dbRoot, "test", "access"))
    .filter((f) => /\.authz\.test\.[cm]?[jt]sx?$/.test(f))
    .map((f) => readFileSync(f, "utf8"))
    .join("\n");
  const errors = functions
    .filter((name) => !new RegExp(`\\b${escapeRegExp(name)}\\s*\\(`).test(tests))
    .map(
      (name) =>
        `packages/db/src/access: ${name}() has no authorization test. Call it in packages/db/test/access/*.authz.test.ts (allowed, denied and cross-family cases)`,
    );
  return { errors, functions: functions.length };
}

/**
 * The Next.js apps in the repo: apps/* packages with an app/ directory.
 * @param {string} repoRoot
 */
export function nextApps(repoRoot) {
  const appsDir = path.join(repoRoot, "apps");
  if (!existsSync(appsDir)) return [];
  return readdirSync(appsDir)
    .map((name) => path.join(appsDir, name))
    .filter((dir) => existsSync(path.join(dir, "package.json")) && existsSync(path.join(dir, "app")))
    .sort();
}

/**
 * The Worker packages in the repo: workers/* with a package.json.
 * @param {string} repoRoot
 */
export function workerPackages(repoRoot) {
  const dir = path.join(repoRoot, "workers");
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter((d) => existsSync(path.join(d, "package.json")))
    .sort();
}

/**
 * Run every check.
 * @param {string} repoRoot
 */
export function checkRepo(repoRoot) {
  const errors = [];
  const summary = [];
  for (const appRoot of nextApps(repoRoot)) {
    const result = checkApp(repoRoot, appRoot);
    errors.push(...result.errors);
    summary.push(
      `${toPosix(path.relative(repoRoot, appRoot))}: ${result.routes} route modules, ${result.tested} with authorization tests, ${result.exempt} exempt (no data access)`,
    );
  }
  for (const workerRoot of workerPackages(repoRoot)) {
    const result = checkApp(repoRoot, workerRoot, { findModules: findWorkerEntryModules, kind: "worker entry point" });
    errors.push(...result.errors);
    summary.push(
      `${toPosix(path.relative(repoRoot, workerRoot))}: ${result.routes} entry points, ${result.tested} with authorization tests, ${result.exempt} exempt (no data access)`,
    );
  }
  const data = checkDataAccess(repoRoot);
  errors.push(...data.errors);
  summary.push(`packages/db: ${data.functions} data-access functions checked for authorization tests`);
  return { errors, summary };
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
  const { errors, summary } = checkRepo(repoRoot);
  for (const line of summary) console.log(line);
  if (errors.length > 0) {
    console.error(`\nAuthorization coverage check failed (${errors.length}):`);
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log("Authorization coverage check passed.");
  }
}
