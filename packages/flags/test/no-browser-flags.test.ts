import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The guard for "flags are evaluated only on the server" (SS-36, SS-169), on
// the model of packages/ai's no-browser-ai test. It scans every workspace and
// fails when:
//   1. any workspace depends on, or imports, a browser or client-side flag
//      SDK: Flagship's client provider, the OpenFeature web / React / Angular
//      SDKs, LaunchDarkly's browser SDKs (and their observability or
//      session-replay add-ons), or another vendor's browser flag SDK,
//   2. a flag-vendor package (Flagship, OpenFeature, LaunchDarkly or another
//      flag vendor) is used anywhere but packages/flags,
//   3. a source file outside packages/flags calls the Flagship API or names a
//      LaunchDarkly host,
//   4. a client component (a "use client" file, or anything in
//      apps/web/components) imports @storybook-studio/flags,
//   5. a NEXT_PUBLIC_ variable (shipped to the browser) mentions flags,
//      Flagship or LaunchDarkly.
//
// The Flagship adapter needs no package at all (it types the Workers binding
// structurally), so today no workspace should depend on any of these.

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const workspaceDirs = ["apps", "packages", "workers"];
const skipDirs = new Set(["node_modules", ".next", ".open-next", ".wrangler", "dist", "coverage", "out", ".turbo", "test-results", "playwright-report"]);
const sourceExtensions = /\.(?:[cm]?[jt]sx?)$/;
const selfPath = "packages/flags/test/no-browser-flags.test.ts";

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (skipDirs.has(name)) continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path, out);
    else out.push(path);
  }
  return out;
}

const files = workspaceDirs.flatMap((d) => walk(join(repoRoot, d)));
const rel = (p: string) => relative(repoRoot, p).split(sep).join("/");
const sources = files
  .filter((f) => sourceExtensions.test(f))
  .map((f) => ({ path: rel(f), text: readFileSync(f, "utf8") }))
  .filter((s) => s.path !== selfPath);
const manifests = files.filter((f) => f.endsWith("package.json")).map((f) => ({ path: rel(f), json: JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown> }));

/** Flag SDKs that run in, or ship to, a browser or client device. Never allowed anywhere. */
const browserSdkPattern = new RegExp(
  "^(?:" +
    [
      // Cloudflare Flagship's browser provider (it needs an API token in the page).
      "@cloudflare/flagship/client(?:/.*)?",
      // OpenFeature's browser and framework SDKs.
      "@openfeature/(?:web-sdk|react-sdk|angular-sdk|vue-sdk|nestjs-sdk-web|core-web)",
      // LaunchDarkly's browser and client-side SDKs and add-ons.
      "@launchdarkly/(?:js-client-sdk(?:-common)?|react-sdk|react-universal-sdk|vue-client-sdk|react-native-client-sdk|node-client-sdk|browser|observability(?:-.+)?|session-replay|o11y|toolbar)",
      "launchdarkly-(?:js-client-sdk|js-sdk-common|react-client-sdk|vue-client-sdk|node-client-sdk|electron-client-sdk)",
      // Other vendors' browser flag SDKs.
      "@statsig/(?:js-client|react-bindings).*",
      "statsig-js",
      "statsig-react",
      "unleash-proxy-client",
      "@unleash/proxy-client-react",
      "@growthbook/growthbook-react",
      "flagsmith",
      "configcat-js(?:-ssr)?",
      "@splitsoftware/splitio-(?:browserjs|react)",
    ].join("|") +
    ")$",
);
/** Any flag-vendor package: only packages/flags may use one. */
const anyFlagVendorPattern =
  /^(?:@cloudflare\/flagship(?:\/.*)?|@openfeature\/.+|@launchdarkly\/.+|launchdarkly-.+|@statsig\/.+|statsig-.+|unleash-.+|@unleash\/.+|@growthbook\/.+|flagsmith(?:-.+)?|configcat-.+|@splitsoftware\/.+|@vercel\/flags|flags)$/;
/** Text that means "talks to a flag vendor directly": only packages/flags may contain it. */
const vendorEndpoints = ["/flagship/apps", "launchdarkly.com", "launchdarkly.us"];

const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

function importsOf(text: string): string[] {
  return [...text.matchAll(importPattern)].map((m) => m[1] ?? "");
}

function dependenciesOf(json: Record<string, unknown>): string[] {
  return ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) =>
    Object.keys((json[field] as Record<string, string> | undefined) ?? {}),
  );
}

/** The file's directive prologue says "use client" (skips blank lines and comments). */
function hasUseClientDirective(text: string): boolean {
  let rest = text;
  for (;;) {
    rest = rest.trimStart();
    if (rest.startsWith("//")) {
      const end = rest.indexOf("\n");
      if (end === -1) return false;
      rest = rest.slice(end + 1);
    } else if (rest.startsWith("/*")) {
      const end = rest.indexOf("*/", 2);
      if (end === -1) return false;
      rest = rest.slice(end + 2);
    } else {
      return rest.startsWith('"use client"') || rest.startsWith("'use client'");
    }
  }
}

function isClientFile(path: string, text: string): boolean {
  return path.startsWith("apps/web/components/") || hasUseClientDirective(text);
}

describe("flags only on the server", () => {
  it("scans the real repo", () => {
    expect(sources.some((s) => s.path === "packages/flags/src/evaluate.ts")).toBe(true);
    expect(sources.some((s) => s.path.startsWith("apps/web/"))).toBe(true);
  });

  it("no workspace depends on a browser or client-side flag SDK", () => {
    const offenders = manifests.flatMap(({ path, json }) => dependenciesOf(json).filter((n) => browserSdkPattern.test(n)).map((n) => `${path}: ${n}`));
    expect(offenders).toEqual([]);
  });

  it("only packages/flags depends on a flag-vendor package", () => {
    const offenders = manifests
      .filter(({ path }) => path !== "packages/flags/package.json")
      .flatMap(({ path, json }) => dependenciesOf(json).filter((n) => anyFlagVendorPattern.test(n)).map((n) => `${path}: ${n}`));
    expect(offenders).toEqual([]);
  });

  it("no source file imports a browser flag SDK, and only packages/flags imports a flag-vendor package", () => {
    const offenders = sources.flatMap((s) =>
      importsOf(s.text)
        .filter((spec) => browserSdkPattern.test(spec) || (anyFlagVendorPattern.test(spec) && !s.path.startsWith("packages/flags/")))
        .map((spec) => `${s.path}: ${spec}`),
    );
    expect(offenders).toEqual([]);
  });

  it("only packages/flags calls a flag vendor's API", () => {
    const offenders = sources
      .filter((s) => !s.path.startsWith("packages/flags/"))
      .flatMap((s) => vendorEndpoints.filter((h) => s.text.includes(h)).map((h) => `${s.path}: ${h}`));
    expect(offenders).toEqual([]);
  });

  it("no client component imports @storybook-studio/flags", () => {
    const offenders = sources
      .filter((s) => isClientFile(s.path, s.text))
      .filter((s) => importsOf(s.text).some((spec) => spec === "@storybook-studio/flags" || spec.startsWith("@storybook-studio/flags/") || spec.includes("packages/flags")))
      .map((s) => s.path);
    expect(offenders).toEqual([]);
  });

  it("no browser-visible variable mentions flags, Flagship or LaunchDarkly", () => {
    const offenders = sources.flatMap((s) => [...s.text.matchAll(/NEXT_PUBLIC_[A-Z0-9_]*(?:LAUNCHDARKLY|LD_|FLAG|OPENFEATURE)[A-Z0-9_]*/g)].map((m) => `${s.path}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  it("recognises the banned packages (self-check)", () => {
    for (const name of [
      "@cloudflare/flagship/client",
      "@openfeature/web-sdk",
      "@openfeature/react-sdk",
      "@launchdarkly/js-client-sdk",
      "launchdarkly-js-client-sdk",
      "launchdarkly-react-client-sdk",
      "@launchdarkly/react-sdk",
      "@launchdarkly/session-replay",
      "@launchdarkly/observability-next",
      "@launchdarkly/toolbar",
      "@statsig/js-client",
      "flagsmith",
    ]) {
      expect(browserSdkPattern.test(name), name).toBe(true);
    }
    for (const name of ["@cloudflare/flagship", "@cloudflare/flagship/server", "@openfeature/server-sdk", "@launchdarkly/cloudflare-server-sdk", "@storybook-studio/flags"]) {
      expect(browserSdkPattern.test(name), name).toBe(false);
    }
    for (const name of ["@cloudflare/flagship", "@cloudflare/flagship/server", "@openfeature/server-sdk", "@launchdarkly/node-server-sdk", "flagsmith-nodejs"]) {
      expect(anyFlagVendorPattern.test(name), name).toBe(true);
    }
    for (const name of ["@storybook-studio/flags", "@cloudflare/workers-types", "@cloudflare/puppeteer", "zod"]) {
      expect(anyFlagVendorPattern.test(name), name).toBe(false);
    }
    expect(isClientFile("apps/web/app/x.tsx", '"use client";\nimport { flagKeys } from "@storybook-studio/flags";')).toBe(true);
    expect(isClientFile("apps/web/lib/x.ts", 'import "server-only";')).toBe(false);
  });
});
