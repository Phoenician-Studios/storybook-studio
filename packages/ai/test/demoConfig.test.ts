import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readAiGatewayConfig } from "../src/config";
import { isDemoProvider, isProviderAllowed } from "../src/providers";

// The committed demo lists (SS-199, owner decision 2026-12-20): staging has
// exactly the vendors the demo needs, dev and production none, and the
// production config can't reach an unsigned vendor however it is read.

const here = path.dirname(fileURLToPath(import.meta.url));
const webWrangler = path.resolve(here, "..", "..", "..", "apps", "web", "wrangler.jsonc");

/** Parse JSONC: drop comments outside strings and trailing commas. */
function readJsonc(file: string): unknown {
  const src = readFileSync(file, "utf8");
  let out = "";
  let inString = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        out += next ?? "";
        i += 1;
      } else if (ch === '"') inString = false;
    } else if (ch === '"') {
      inString = true;
      out += ch;
    } else if (ch === "/" && next === "/") {
      while (i < src.length && src[i] !== "\n") i += 1;
      out += "\n";
    } else if (ch === "/" && next === "*") {
      i = src.indexOf("*/", i + 2) + 1;
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

interface WranglerConfig {
  readonly vars?: Readonly<Record<string, string>>;
  readonly env: Readonly<Record<string, { readonly vars: Readonly<Record<string, string>> }>>;
}

const config = readJsonc(webWrangler) as WranglerConfig;
const varsOf = (env: string) => config.env[env]?.vars ?? {};
const secrets = { AI_GATEWAY_ACCOUNT_ID: "0".repeat(32), AI_GATEWAY_TOKEN: "synthetic-token-0123456789" };

describe("apps/web wrangler.jsonc: AI_DEMO_PROVIDERS", () => {
  it("staging lists exactly the demo's vendors", () => {
    expect(varsOf("staging").AI_DEMO_PROVIDERS?.split(",").sort()).toEqual(["anthropic", "azure-content-safety", "openai"]);
  });

  it("dev and production list none, and local has no demo list", () => {
    expect(varsOf("dev").AI_DEMO_PROVIDERS).toBe("");
    expect(varsOf("production").AI_DEMO_PROVIDERS).toBe("");
    expect(config.vars?.AI_DEMO_PROVIDERS).toBeUndefined();
  });

  it("staging's committed vars reach the demo vendors, all through demo mode", () => {
    const gates = readAiGatewayConfig({ ...varsOf("staging"), ...secrets });
    if (gates === null) throw new Error("expected a staging config");
    for (const id of ["openai", "anthropic", "azure-content-safety"]) {
      expect(isProviderAllowed(id, gates)).toBe(true);
      expect(isDemoProvider(id, gates)).toBe(true);
    }
    expect(isProviderAllowed("azure-speech", gates)).toBe(false);
  });

  it("production's vars with staging's demo list copied in still reach no unsigned vendor", () => {
    const gates = readAiGatewayConfig({ ...varsOf("production"), AI_DEMO_PROVIDERS: varsOf("staging").AI_DEMO_PROVIDERS, ...secrets });
    if (gates === null) throw new Error("expected a production config");
    for (const id of ["openai", "anthropic", "azure-content-safety"]) expect(isProviderAllowed(id, gates)).toBe(false);
  });
});
