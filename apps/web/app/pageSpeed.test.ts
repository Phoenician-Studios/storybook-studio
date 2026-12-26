import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Page navigation stays quick (SS-236, docs/page-speed.md). Without a loading
// screen a tap shows nothing until the server has finished the whole page, and
// a Worker far from D1 pays that distance on every query.

const pages = readdirSync(__dirname, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith("page.tsx"))
  .map((file) => relative(__dirname, dirname(join(__dirname, file))))
  .sort();

/** Pages without a loading screen, each with a reason. */
const exempt: Readonly<Record<string, string>> = {
  "(account)/sign-in": "sends a signed-in parent on with a real redirect, and reads no family data",
  "(account)/sign-up": "sends a signed-in parent on with a real redirect, and reads no family data",
  "(marketing)": "public and indexed: search engines need the whole page and its status",
  "(marketing)/account-deleted": "static",
  "(marketing)/privacy": "static",
  "(marketing)/waitlist/confirm": "opened from an email, never from a link in the app",
  "(marketing)/waitlist/leave": "opened from an email, never from a link in the app",
  "(shared)/share/[token]": "opened from outside the app, and a link that is off must answer 404",
  "(staff)/admin/enroll": "opened from an enrollment link, never from a link in the app",
  "(staff)/admin/sign-in": "reads no data",
};

describe("loading screens", () => {
  it("every page has a loading.tsx beside it, or a reason not to", () => {
    expect(pages.length).toBeGreaterThan(30);
    const missing = pages.filter((page) => !(page in exempt) && !existsSync(join(__dirname, page, "loading.tsx")));
    expect(missing, "add a loading.tsx (components/loading/PageLoading.tsx) beside these pages").toEqual([]);
  });

  it("lists no exemption that isn't needed", () => {
    expect(Object.keys(exempt).filter((page) => !pages.includes(page) || existsSync(join(__dirname, page, "loading.tsx")))).toEqual([]);
  });
});

interface WranglerConfig {
  readonly placement?: { readonly region?: string };
  readonly env: Readonly<Record<string, { readonly placement?: { readonly region?: string } }>>;
}

describe("the Worker's place", () => {
  it("is beside D1 in every environment", () => {
    const file = join(__dirname, "..", "wrangler.jsonc");
    const { config } = ts.parseConfigFileTextToJson(file, readFileSync(file, "utf8")) as { config: WranglerConfig };
    expect(Object.keys(config.env).sort()).toEqual(["dev", "production", "staging"]);
    for (const [name, env] of Object.entries(config.env)) {
      // An environment inherits the top level's placement unless it sets its own.
      expect((env.placement ?? config.placement)?.region, name).toBe("aws:us-east-1");
    }
  });
});
