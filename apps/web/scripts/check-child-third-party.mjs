// Static check (SS-119): nothing a child screen loads may come from another
// origin. Walks the app's own import graph from the child-facing entry points
// (the root layout and not-found page, and every file under app/(editor),
// app/(kids) and app/(shared)) and fails when a reachable file:
//   - imports next/script or next/font/google (third-party scripts and fonts),
//   - imports a known third-party analytics, tracking or ads package,
//   - names an http(s) URL on another host in code or CSS,
//   - renders an <iframe>.
// The E2E network audit (e2e/child-network-audit.spec.ts) checks the same
// thing in a browser; this one fails without a browser run. Runs as part of
// `npm run lint`. See docs/network-audit.md.
//
// Usage: node scripts/check-child-third-party.mjs [appDir]

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Route groups (and files) that children reach in kid mode, and the shared copy of a book (SS-103), which children read too. */
export const childEntryPoints = ["app/layout.tsx", "app/not-found.tsx", "app/(editor)", "app/(kids)", "app/(shared)"];

/**
 * Hosts a child-reachable file may name because the browser never requests
 * them. Each needs a reason. Third-party vendors never go here: an approved
 * integral vendor goes in `childRouteApprovedOrigins` (lib/security/csp.ts)
 * after a terms check.
 */
export const nonBrowserHosts = new Map([
  ["localhost", "local development only"],
  ["example.com", "reserved example domain (RFC 2606), placeholders only"],
  ["example.test", "reserved test domain (RFC 2606), synthetic data only"],
  ["www.w3.org", "XML/SVG namespace identifiers, never fetched"],
]);

/** Import specifiers that load a third-party script or font. */
const forbiddenModules = new Map([
  ["next/script", "loads scripts; child screens load only the app's own bundles"],
  ["next/font/google", "fetches fonts from Google; self-host fonts (for example @fontsource) instead"],
  ["@next/third-parties", "embeds third-party scripts (Google Analytics, Tag Manager, Maps, YouTube)"],
]);

/** Third-party analytics, tracking, session-replay, ads and error-reporting SDKs (prefix match: "posthog" covers "posthog-js"). */
const forbiddenPackagePrefixes = [
  "@vercel/analytics",
  "@vercel/speed-insights",
  "react-ga",
  "ga-4-react",
  "@analytics/",
  "analytics",
  "@segment/",
  "mixpanel",
  "posthog",
  "@amplitude/",
  "amplitude-js",
  "@sentry/",
  "@datadog/",
  "@bugsnag/",
  "@hotjar/",
  "react-hotjar",
  "logrocket",
  "@fullstory/",
  "@heap/",
  "react-gtm",
  "react-facebook-pixel",
  "@intercom/",
  "@stripe/stripe-js",
  "@cloudflare/web-analytics",
  "@google-analytics/",
  "firebase",
  "@firebase/",
  "launchdarkly-js-client-sdk",
  "@launchdarkly/js-client-sdk",
];

const codeExtensions = [".ts", ".tsx", ".mts", ".js", ".jsx", ".mjs"];
const scannedExtensions = [...codeExtensions, ".css"];

function isTestFile(file) {
  return /\.(test|spec)\.[a-z]+$/.test(file) || file.includes(`${"/"}e2e${"/"}`);
}

function listFiles(path) {
  if (!existsSync(path)) return [];
  if (statSync(path).isFile()) return [path];
  return readdirSync(path, { withFileTypes: true }).flatMap((entry) => {
    const full = join(path, entry.name);
    return entry.isDirectory() ? listFiles(full) : [full];
  });
}

/** Strip comments (keeping line numbers) so a URL in a comment doesn't count. */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:"'`\\])\/\/[^\n]*/g, (_match, before) => before);
}

function lineOf(source, index) {
  return source.slice(0, index).split("\n").length;
}

/** The app-local file an import specifier points to, or null for a package. */
function resolveLocal(appDir, fromFile, specifier) {
  let base;
  if (specifier.startsWith("@/")) base = join(appDir, specifier.slice(2));
  else if (specifier.startsWith(".")) base = resolve(dirname(fromFile), specifier);
  else return null;
  const candidates = [
    base,
    ...scannedExtensions.map((ext) => base + ext),
    ...codeExtensions.map((ext) => join(base, `index${ext}`)),
  ];
  return candidates.find((candidate) => existsSync(candidate) && statSync(candidate).isFile()) ?? null;
}

function specifiersIn(source) {
  const found = [];
  const patterns = [
    /\b(?:import|export)\s[^"'`;]*?\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bnew\s+URL\s*\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,
    /@import\s+(?:url\()?["']([^"']+)["']/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.push({ specifier: match[1], index: match.index });
  }
  return found;
}

function isForbiddenPackage(specifier) {
  if (forbiddenModules.has(specifier)) return forbiddenModules.get(specifier);
  const hit = forbiddenPackagePrefixes.find((prefix) => specifier.startsWith(prefix));
  return hit ? "a third-party analytics, tracking, ads or error-reporting SDK" : null;
}

function hostAllowed(host) {
  const bare = host.toLowerCase().replace(/:\d+$/, "");
  return nonBrowserHosts.has(bare) || bare === "127.0.0.1";
}

/** Problems in one file's own source. */
function checkSource(file, source, appDir) {
  const problems = [];
  const where = (index) => `${relative(appDir, file)}:${lineOf(source, index)}`;
  const code = stripComments(source);

  for (const { specifier, index } of specifiersIn(code)) {
    const reason = isForbiddenPackage(specifier);
    if (reason) problems.push(`${where(index)} imports "${specifier}": ${reason}`);
  }
  for (const match of code.matchAll(/(?:\bhttps?:)?\/\/([a-z0-9.-]+\.[a-z]{2,}|localhost)(?::\d+)?(?=[/"'`)\s?#]|$)/gi)) {
    const prefix = code.slice(Math.max(0, match.index - 6), match.index);
    // Protocol-relative URLs only count inside a string or url(); skip "a // b".
    if (!match[0].startsWith("http") && !/["'`(]\s*$/.test(prefix)) continue;
    if (!hostAllowed(match[1])) problems.push(`${where(match.index)} names another origin: ${match[0]}`);
  }
  if (extname(file) !== ".css") {
    for (const match of code.matchAll(/<iframe\b/g)) {
      problems.push(`${where(match.index)} renders an <iframe>: child screens embed nothing from another origin`);
    }
  }
  return problems;
}

/** Every app-local file reachable from the child entry points, with the problems found. */
export function checkChildThirdParty(appDir) {
  const queue = childEntryPoints
    .flatMap((entry) => listFiles(join(appDir, entry)))
    .filter((file) => scannedExtensions.includes(extname(file)) && !isTestFile(file));
  const seen = new Set();
  const problems = [];
  while (queue.length > 0) {
    const file = queue.shift();
    if (seen.has(file)) continue;
    seen.add(file);
    const source = readFileSync(file, "utf8");
    problems.push(...checkSource(file, source, appDir));
    for (const { specifier } of specifiersIn(stripComments(source))) {
      const local = resolveLocal(appDir, file, specifier);
      if (local && !seen.has(local) && scannedExtensions.includes(extname(local))) queue.push(local);
    }
  }
  return { files: [...seen].map((file) => relative(appDir, file)).sort(), problems };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const appDir = resolve(process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), ".."));
  const { files, problems } = checkChildThirdParty(appDir);
  if (problems.length > 0) {
    console.error("Third-party code reachable from child screens (SS-119, docs/network-audit.md):");
    for (const problem of problems) console.error(`  ${problem}`);
    process.exit(1);
  }
  console.log(`check-child-third-party: ${files.length} child-reachable files, no third-party origins.`);
}
