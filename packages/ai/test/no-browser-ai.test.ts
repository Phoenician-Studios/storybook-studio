import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The guard for "no AI calls from the browser" (SS-34). It scans every
// workspace's source and fails when:
//   1. a file outside packages/ai names AI Gateway's or an AI provider's host,
//   2. any workspace depends on, or imports, an AI provider SDK (the one
//      client in packages/ai calls the gateway with plain fetch),
//   3. a client component (a "use client" file, or anything in
//      apps/web/components) imports @storybook-studio/ai,
//   4. a NEXT_PUBLIC_ variable (shipped to the browser) mentions AI or the gateway.

const repoRoot = fileURLToPath(new URL("../../..", import.meta.url));
const workspaceDirs = ["apps", "packages", "workers"];
const skipDirs = new Set(["node_modules", ".next", ".open-next", ".wrangler", "dist", "coverage", "out", ".turbo", "test-results", "playwright-report"]);
const sourceExtensions = /\.(?:[cm]?[jt]sx?)$/;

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
const sources = files.filter((f) => sourceExtensions.test(f)).map((f) => ({ path: rel(f), text: readFileSync(f, "utf8") }));
const manifests = files.filter((f) => f.endsWith("package.json")).map((f) => ({ path: rel(f), json: JSON.parse(readFileSync(f, "utf8")) as Record<string, unknown> }));

const aiHosts = [
  "gateway.ai.cloudflare.com",
  "api.anthropic.com",
  "api.openai.com",
  "generativelanguage.googleapis.com",
  "aiplatform.googleapis.com",
  "api.elevenlabs.io",
  "api.replicate.com",
  "api.stability.ai",
  // SS-72 / SS-107: Azure AI Speech and Content Safety, reached only through AI Gateway custom providers.
  "stt.speech.microsoft.com",
  "tts.speech.microsoft.com",
  "api.cognitive.microsoft.com",
  "cognitiveservices.azure.com",
];

const aiSdkPattern = /^(?:microsoft-cognitiveservices-speech-sdk$|@azure\/|@anthropic-ai\/|openai$|@google\/genai$|@google\/generative-ai$|@google-cloud\/vertexai$|elevenlabs$|@elevenlabs\/|ai$|@ai-sdk\/|replicate$|@cloudflare\/ai)/;
const importPattern = /(?:\bfrom\s*|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)["']([^"']+)["']/gm;

function importsOf(text: string): string[] {
  return [...text.matchAll(importPattern)].map((m) => m[1] ?? "");
}

/** The file's directive prologue says "use client": skips blank lines and comments before it, without a backtracking regex. */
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

describe("no AI calls from the browser", () => {
  it("scans the real repo", () => {
    expect(sources.some((s) => s.path === "packages/ai/src/client.ts")).toBe(true);
    expect(sources.some((s) => s.path.startsWith("apps/web/"))).toBe(true);
  });

  it("only packages/ai names AI Gateway or an AI provider's host", () => {
    const offenders = sources
      .filter((s) => !s.path.startsWith("packages/ai/"))
      .flatMap((s) => aiHosts.filter((h) => s.text.includes(h)).map((h) => `${s.path}: ${h}`));
    expect(offenders).toEqual([]);
  });

  it("no workspace depends on an AI provider SDK", () => {
    const offenders = manifests.flatMap(({ path, json }) =>
      ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"].flatMap((field) =>
        Object.keys((json[field] as Record<string, string> | undefined) ?? {})
          .filter((name) => aiSdkPattern.test(name))
          .map((name) => `${path}: ${name}`),
      ),
    );
    expect(offenders).toEqual([]);
  });

  it("no source file imports an AI provider SDK", () => {
    const offenders = sources.flatMap((s) => importsOf(s.text).filter((spec) => aiSdkPattern.test(spec)).map((spec) => `${s.path}: ${spec}`));
    expect(offenders).toEqual([]);
  });

  it("no client component imports @storybook-studio/ai", () => {
    const offenders = sources
      .filter((s) => isClientFile(s.path, s.text))
      .filter((s) => importsOf(s.text).some((spec) => spec === "@storybook-studio/ai" || spec.startsWith("@storybook-studio/ai/") || spec.includes("packages/ai")))
      .map((s) => s.path);
    expect(offenders).toEqual([]);
  });

  it("no browser-visible variable mentions AI or the gateway", () => {
    const offenders = sources.flatMap((s) => [...s.text.matchAll(/NEXT_PUBLIC_[A-Z0-9_]*(?:AI|GATEWAY)[A-Z0-9_]*/g)].map((m) => `${s.path}: ${m[0]}`));
    expect(offenders).toEqual([]);
  });

  it("detects a client component (self-check)", () => {
    expect(isClientFile("apps/web/app/x.tsx", '"use client";\nimport { createAiClient } from "@storybook-studio/ai";')).toBe(true);
    expect(isClientFile("apps/web/app/x.tsx", "// note\n'use client'\n")).toBe(true);
    expect(isClientFile("apps/web/app/x.tsx", "/* a\n * header */\n// more\n\n\"use client\";")).toBe(true);
    expect(isClientFile("apps/web/app/x.ts", 'import "server-only";')).toBe(false);
    expect(isClientFile("apps/web/app/x.ts", "/* never closed")).toBe(false);
    expect(isClientFile("apps/web/app/x.ts", "/*" + "*//*".repeat(5000))).toBe(false);
    // Built at run time so this file doesn't trip its own scan.
    const sample = ["imp", "ort { a } fr", 'om "@anthropic-ai/sdk";\nconst m = await imp', 'ort("openai");'].join("");
    expect(importsOf(sample).filter((s) => aiSdkPattern.test(s))).toEqual(["@anthropic-ai/sdk", "openai"]);
  });

  // SS-72: voice typing records in the browser with plain Web Audio and sends
  // the clip to our own server. The browser's own speech recognition sends
  // audio to the browser vendor's cloud in most browsers, so it is never used.
  it("never uses the browser's own speech recognition", () => {
    const usage = /new\s+(?:window\.)?(?:webkit)?SpeechRecognition\b|\bwebkitSpeechRecognition\b|window\.SpeechRecognition\b|\bSpeechRecognition\s*\(/;
    const offenders = sources.filter((s) => !s.path.startsWith("packages/ai/test/") && usage.test(s.text)).map((s) => s.path);
    expect(offenders).toEqual([]);
  });
});
