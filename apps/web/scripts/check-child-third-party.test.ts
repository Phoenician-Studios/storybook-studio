import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
// @ts-expect-error: a plain .mjs script with no type declaration
import { checkChildThirdParty } from "./check-child-third-party.mjs";

interface Result {
  files: string[];
  problems: string[];
}

const check = checkChildThirdParty as (appDir: string) => Result;

let appDir = "";

function write(path: string, content: string) {
  const full = join(appDir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function fixture(files: Record<string, string>): Result {
  appDir = mkdtempSync(join(tmpdir(), "child-third-party-"));
  write("app/layout.tsx", 'import "./globals.css";\nexport default function Root() { return null; }\n');
  write("app/globals.css", "body { margin: 0; }\n");
  for (const [path, content] of Object.entries(files)) write(path, content);
  return check(appDir);
}

afterEach(() => {
  if (appDir) rmSync(appDir, { recursive: true, force: true });
});

describe("check-child-third-party", () => {
  it("passes the app as it is", () => {
    const result = check(join(__dirname, ".."));
    expect(result.problems).toEqual([]);
    expect(result.files).toContain("app/(kids)/kids/home/page.tsx");
    expect(result.files).toContain("app/(editor)/books/[bookId]/pages/[number]/page.tsx");
    // Turnstile is on the sign-in pages only, never reachable from a child screen.
    expect(result.files).not.toContain("components/account/Turnstile.tsx");
  });

  it("passes first-party code", () => {
    const result = fixture({
      "app/(kids)/kids/page.tsx": 'import { Pad } from "@/components/Pad";\nexport default function P() { return Pad; }\n',
      "components/Pad.tsx": 'export const Pad = "/media/abc"; // see https://example.org/docs\n',
    });
    expect(result.problems).toEqual([]);
    expect(result.files).toContain("components/Pad.tsx");
  });

  it("fails on next/script in a component a child route imports", () => {
    const result = fixture({
      "app/(editor)/editor/page.tsx": 'import { Widget } from "../../../components/Widget";\nexport default Widget;\n',
      "components/Widget.tsx": 'import Script from "next/script";\nexport const Widget = Script;\n',
    });
    expect(result.problems).toEqual([expect.stringContaining('components/Widget.tsx:1 imports "next/script"')]);
  });

  it("fails on next/font/google and on a tracking SDK", () => {
    const result = fixture({
      "app/(kids)/layout.tsx":
        'import { Inter } from "next/font/google";\nimport { Analytics } from "@vercel/analytics/react";\nimport posthog from "posthog-js";\n',
    });
    expect(result.problems).toHaveLength(3);
    expect(result.problems.join("\n")).toMatch(/next\/font\/google/);
    expect(result.problems.join("\n")).toMatch(/@vercel\/analytics\/react/);
    expect(result.problems.join("\n")).toMatch(/posthog-js/);
  });

  it("fails on an external script URL, also through a deeper import", () => {
    const result = fixture({
      "app/(kids)/kids/page.tsx": 'import "@/lib/a";\n',
      "lib/a.ts": 'export * from "./b";\n',
      "lib/b.ts": 'const s = document.createElement("script");\ns.src = "https://tracker.example.net/pixel.js";\n',
    });
    expect(result.problems).toEqual([expect.stringContaining("lib/b.ts:2 names another origin: https://tracker.example.net")]);
  });

  it("fails on a protocol-relative URL, a CSS import from another origin and an iframe", () => {
    const result = fixture({
      "app/globals.css": '@import url("https://fonts.googleapis.com/css2?family=Inter");\n',
      "app/(editor)/editor/page.tsx": 'export default function P() { return <iframe src={"//video.example.net/x"} />; }\n',
    });
    expect(result.problems.join("\n")).toMatch(/globals\.css:1 names another origin: https:\/\/fonts\.googleapis\.com/);
    expect(result.problems.join("\n")).toMatch(/page\.tsx:1 names another origin: \/\/video\.example\.net/);
    expect(result.problems.join("\n")).toMatch(/renders an <iframe>/);
  });

  it("ignores files only parent screens reach", () => {
    const result = fixture({
      "app/(account)/sign-in/page.tsx": 'import Script from "next/script";\nconst u = "https://challenges.cloudflare.com/x.js";\n',
    });
    expect(result.problems).toEqual([]);
  });
});
