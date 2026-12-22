import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it } from "vitest";
import {
  childRouteApprovedOrigins,
  contentSecurityPolicy,
  securityHeaderRules,
  turnstileOrigin,
  turnstilePaths,
} from "./csp";

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name = "", ...values] = part.trim().split(/\s+/);
      return [name, values];
    }),
  );
}

/** A `headers()` source matched against a path with Next.js's own matcher (path-to-regexp). */
function matches(source: string, path: string): boolean {
  return getPathMatch(source, { removeUnnamedParams: true, strict: true })(path) !== false;
}

function policyFor(path: string, development = false): string | undefined {
  let value: string | undefined;
  for (const rule of securityHeaderRules(development)) {
    if (!matches(rule.source, path)) continue;
    value = rule.headers.find((header) => header.key === "Content-Security-Policy")?.value ?? value;
  }
  return value;
}

describe("child-route Content Security Policy", () => {
  const policy = directives(contentSecurityPolicy({ turnstile: false, development: false }));

  it("names no other origin: every source is 'self', a keyword or a local scheme", () => {
    for (const [name, values] of policy) {
      for (const value of values) {
        expect(value, `${name} ${value}`).toMatch(/^('[a-z-]+'|data:|blob:)$/);
      }
    }
  });

  it("blocks scripts, frames and plugins from other origins", () => {
    expect(policy.get("script-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(policy.get("default-src")).toEqual(["'self'"]);
    expect(policy.get("connect-src")).toEqual(["'self'"]);
    expect(policy.get("frame-src")).toEqual(["'none'"]);
    expect(policy.get("object-src")).toEqual(["'none'"]);
    expect(policy.get("frame-ancestors")).toEqual(["'none'"]);
    expect(policy.get("base-uri")).toEqual(["'self'"]);
    expect(policy.get("form-action")).toEqual(["'self'"]);
  });

  it("has no approved third-party vendors for child routes", () => {
    expect(childRouteApprovedOrigins).toEqual([]);
  });

  it("allows eval only under next dev", () => {
    expect(policy.get("script-src")).not.toContain("'unsafe-eval'");
    const dev = directives(contentSecurityPolicy({ turnstile: false, development: true }));
    expect(dev.get("script-src")).toContain("'unsafe-eval'");
  });
});

describe("Turnstile pages", () => {
  it("add Turnstile's origin and nothing else", () => {
    const strict = directives(contentSecurityPolicy({ turnstile: false, development: false }));
    const turnstile = directives(contentSecurityPolicy({ turnstile: true, development: false }));
    for (const [name, values] of turnstile) {
      const added = values.filter((value) => !strict.get(name)?.includes(value));
      for (const value of added) expect(`${name} ${value}`).toBe(`${name} ${turnstileOrigin}`);
    }
    expect(turnstile.get("script-src")).toContain(turnstileOrigin);
    expect(turnstile.get("frame-src")).toEqual([turnstileOrigin]);
  });
});

describe("securityHeaderRules", () => {
  const childPaths = [
    // The rest of the marketing group stays strict: only "/" has the waitlist form (SS-45).
    "/privacy",
    "/waitlist/confirm",
    "/waitlist/leave",
    "/account-deleted",
    "/kids",
    "/kids/home",
    "/kids/grown-up",
    "/editor",
    "/planner",
    "/books/b1/plan",
    "/books/b1/pages/1",
    "/books/b1/cover",
    "/books/b1/flipbook",
    "/books/b1/share",
    "/share/some-secret",
    "/family",
    "/sign-in-help",
    "/sign-up/extra",
  ];

  it.each(childPaths)("sends the strict policy on %s", (path) => {
    expect(policyFor(path)).toBe(contentSecurityPolicy({ turnstile: false, development: false }));
  });

  it.each(turnstilePaths)("sends the Turnstile policy on %s only", (path) => {
    expect(policyFor(path)).toBe(contentSecurityPolicy({ turnstile: true, development: false }));
  });

  it.each(["/media/some-token", "/books/b1/pdf/some-token", "/settings/privacy/export/archive/some-token"])(
    "leaves %s to the route's own sandbox policy",
    (path) => {
      expect(policyFor(path)).toBeUndefined();
    },
  );

  it.each(["/books/b1/pdf", "/settings/privacy/export/archive", "/settings/privacy/export", "/books/b1/pdf/x/y"])(
    "still sends the strict policy on %s",
    (path) => {
      expect(policyFor(path)).toBe(contentSecurityPolicy({ turnstile: false, development: false }));
    },
  );

  it("keeps shared pages (SS-103) out of search engines and their address out of referrers, and only those", () => {
    const headersFor = (path: string) => Object.fromEntries(securityHeaderRules(false).filter((rule) => matches(rule.source, path)).flatMap((rule) => rule.headers.map((h) => [h.key, h.value])));
    expect(headersFor("/share/some-secret")).toMatchObject({ "X-Robots-Tag": expect.stringContaining("noindex"), "Referrer-Policy": "no-referrer" });
    expect(headersFor("/privacy")).not.toHaveProperty("X-Robots-Tag");
  });

  it("uses the dev policy under next dev", () => {
    expect(policyFor("/kids", true)).toBe(contentSecurityPolicy({ turnstile: false, development: true }));
  });
});
