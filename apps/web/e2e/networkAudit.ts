import type { Page, Request, Response } from "@playwright/test";
import { childRouteApprovedOrigins } from "../lib/security/csp";

// The network audit's recording (SS-119, docs/network-audit.md), shared by the
// child screens' spec and the shared copy's (SS-103).

interface Violation {
  readonly blockedURI: string;
  readonly directive: string;
}

declare global {
  interface Window {
    __reportCspViolation?: (violation: Violation) => Promise<void>;
  }
}

/**
 * Every CSP violation on every document, kept in the test process so a later
 * navigation can't drop one (blocked inline scripts make no request).
 */
export async function collectViolations(page: Page, audit: Audit): Promise<(Violation & { screen: string })[]> {
  const violations: (Violation & { screen: string })[] = [];
  await page.exposeBinding("__reportCspViolation", (_source, violation: Violation) => {
    if (audit.recording) violations.push({ ...violation, screen: audit.screen });
  });
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) => {
      void window.__reportCspViolation?.({ blockedURI: event.blockedURI, directive: event.effectiveDirective });
    });
  });
  return violations;
}

export interface Audit {
  readonly requests: { url: string; screen: string; failure?: string }[];
  readonly documents: { url: string; csp: string | null }[];
  screen: string;
  recording: boolean;
}

export function startAudit(page: Page): Audit {
  const audit: Audit = { requests: [], documents: [], screen: "", recording: false };
  page.on("request", (request: Request) => {
    if (audit.recording) audit.requests.push({ url: request.url(), screen: audit.screen });
  });
  page.on("requestfailed", (request: Request) => {
    const entry = audit.requests.findLast((recorded) => recorded.url === request.url());
    if (entry) entry.failure = request.failure()?.errorText ?? "failed";
  });
  page.on("response", (response: Response) => {
    if (!audit.recording || response.request().resourceType() !== "document") return;
    if (response.status() >= 300 && response.status() < 400) return;
    audit.documents.push({ url: response.url(), csp: response.headers()["content-security-policy"] ?? null });
  });
  return audit;
}

/** Third-party: any http(s) or ws(s) request whose origin isn't the app's own or an approved vendor. */
export function thirdParty(audit: Audit, appOrigin: string) {
  return audit.requests.filter(({ url }) => {
    const parsed = new URL(url);
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") return false;
    const origin = parsed.origin.replace(/^ws/, "http");
    return origin !== appOrigin && !childRouteApprovedOrigins.includes(origin);
  });
}

/**
 * Wait until the page has loaded and made no new request for a moment.
 * (Playwright's "networkidle" doesn't apply to client-side navigations.)
 */
export async function settle(page: Page, audit: Audit) {
  await page.waitForLoadState("load");
  let seen = -1;
  for (let i = 0; i < 30 && seen !== audit.requests.length; i++) {
    seen = audit.requests.length;
    await page.waitForTimeout(750);
  }
}
