import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The book-room Worker's wrangler.jsonc, and the BOOK_ROOM bindings that point
// at it from the web app and the jobs Worker (SS-121). Free plan: SQLite
// storage only, no Cron Triggers, no route.

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "..", "..", "..");

/** Parse JSONC: drop comments outside strings and trailing commas. */
function readJsonc(file: string): Config {
  const src = readFileSync(path.join(repoRoot, file), "utf8");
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
    } else out += ch;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1")) as Config;
}

interface Section {
  name: string;
  workers_dev?: boolean;
  preview_urls?: boolean;
  routes?: unknown;
  route?: unknown;
  triggers?: unknown;
  durable_objects?: { bindings: { name: string; class_name: string; script_name?: string }[] };
  migrations?: { tag: string; new_sqlite_classes?: string[]; new_classes?: string[] }[];
  d1_databases?: { binding: string; database_id: string }[];
}
interface Config extends Section {
  env: Record<string, Section>;
}

const environments = ["dev", "staging", "production"] as const;
const room = readJsonc("workers/book-room/wrangler.jsonc");
const web = readJsonc("apps/web/wrangler.jsonc");
const jobs = readJsonc("workers/jobs/wrangler.jsonc");

function sections(config: Config): [string, Section][] {
  return [["local", config], ...environments.map((e): [string, Section] => [e, config.env[e] as Section])];
}

describe("workers/book-room/wrangler.jsonc", () => {
  it.each(sections(room))("%s: declares the BookRoom class with SQLite storage (the only kind the Free plan has)", (env, s) => {
    expect(s.name).toBe(`storybook-studio-book-room-${env}`);
    expect(s.durable_objects?.bindings).toEqual([{ name: "BOOK_ROOM", class_name: "BookRoom" }]);
    expect(s.migrations).toEqual([{ tag: "v1", new_sqlite_classes: ["BookRoom"] }]);
    expect(JSON.stringify(s.migrations)).not.toContain("new_classes\"");
  });

  it.each(sections(room))("%s: no route, no workers.dev, no preview URLs, no Cron Triggers", (_env, s) => {
    expect(s.workers_dev).toBe(false);
    expect(s.preview_urls).toBe(false);
    expect(s.routes).toBeUndefined();
    expect(s.route).toBeUndefined();
    expect(s.triggers).toBeUndefined();
  });

  it.each(sections(room))("%s: uses the same D1 database as the web app", (env, s) => {
    const webSection = env === "local" ? web : (web.env[env] as Section);
    expect(s.d1_databases?.[0]?.database_id).toBe(webSection.d1_databases?.[0]?.database_id);
  });
});

describe("the BOOK_ROOM bindings that use it", () => {
  for (const [file, config] of [
    ["apps/web/wrangler.jsonc", web],
    ["workers/jobs/wrangler.jsonc", jobs],
  ] as const) {
    it.each(sections(config))(`${file} %s: points at this environment's book-room Worker`, (env, s) => {
      expect(s.durable_objects?.bindings).toEqual([{ name: "BOOK_ROOM", class_name: "BookRoom", script_name: `storybook-studio-book-room-${env}` }]);
      expect(s.migrations).toBeUndefined();
    });
  }
});
