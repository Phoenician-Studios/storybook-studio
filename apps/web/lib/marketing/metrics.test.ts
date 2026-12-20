import { beforeEach, describe, expect, it, vi } from "vitest";

// Landing page and waitlist counts (SS-48): written on the server to
// MARKETING_METRICS, never throwing, skipping bots and prefetches. The
// request headers are read to decide, never written. Synthetic data only.

const getBindings = vi.fn();
const requestHeaders = vi.fn();
const log = vi.fn();
vi.mock("@/lib/bindings", () => ({ getBindings: () => getBindings() }));
vi.mock("next/headers", () => ({ headers: () => requestHeaders() }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));

const { isCountableVisit, recordLandingVisit, recordMarketing } = await import("./metrics");

const browser = "Mozilla/5.0 (Synthetic; rv:1.0) Gecko/20100101 Firefox/1.0";
const points: unknown[] = [];
const dataset = { writeDataPoint: (p: unknown) => void points.push(p) };

beforeEach(() => {
  for (const mock of [getBindings, requestHeaders, log]) mock.mockReset();
  points.length = 0;
  getBindings.mockResolvedValue({ marketingMetrics: dataset, appEnv: "staging" });
  requestHeaders.mockResolvedValue(new Headers({ "user-agent": browser }));
});

describe("isCountableVisit", () => {
  it("counts a browser's own navigation", () => {
    expect(isCountableVisit(new Headers({ "user-agent": browser }))).toBe(true);
  });

  it("skips bots, link previews, scripted clients, a missing user agent, and prefetches", () => {
    for (const ua of ["Googlebot/2.1", "Slackbot-LinkExpanding 1.0", "facebookexternalhit/1.1", "facebookexternalhit/1.1 (+http://www.facebook.com/externalhit_uatext.php)", "meta-externalagent/1.1", "WhatsApp/2.23.20.0", "Mozilla/5.0 (compatible; Embedly/0.2)", "Iframely/1.3.1", "curl/8.0", "python-requests/2.31", "HeadlessChrome/120", "UptimeRobot/2.0", ""]) {
      expect(isCountableVisit(new Headers({ "user-agent": ua })), ua).toBe(false);
    }
    expect(isCountableVisit(new Headers({ "user-agent": browser, "next-router-prefetch": "1" }))).toBe(false);
    expect(isCountableVisit(new Headers({ "user-agent": browser, purpose: "prefetch" }))).toBe(false);
    expect(isCountableVisit(new Headers({ "user-agent": browser, "sec-purpose": "prefetch;prerender" }))).toBe(false);
  });
});

describe("recordLandingVisit", () => {
  it("writes one landing.viewed point with the environment and variant only: nothing from the request", async () => {
    requestHeaders.mockResolvedValue(new Headers({ "user-agent": browser, "x-forwarded-for": "192.0.2.7", referer: "https://example.test/?utm_source=synthetic", cookie: "a=b" }));
    await recordLandingVisit();
    expect(points).toEqual([{ indexes: ["landing.viewed"], blobs: ["landing.viewed", "staging", "none"], doubles: [1] }]);
    const written = JSON.stringify(points);
    for (const leaked of ["192.0.2.7", "example.test", "Mozilla", "a=b"]) expect(written).not.toContain(leaked);
  });

  it("writes nothing for a bot", async () => {
    requestHeaders.mockResolvedValue(new Headers({ "user-agent": "Googlebot/2.1" }));
    await recordLandingVisit();
    expect(points).toEqual([]);
    expect(getBindings).not.toHaveBeenCalled();
  });

  it("never throws: no request headers, no bindings, no dataset, or a failing write", async () => {
    requestHeaders.mockRejectedValueOnce(new Error("outside a request"));
    await expect(recordLandingVisit()).resolves.toBeUndefined();
    getBindings.mockRejectedValueOnce(new TypeError("no bindings"));
    await expect(recordLandingVisit()).resolves.toBeUndefined();
    getBindings.mockResolvedValueOnce({ marketingMetrics: undefined, appEnv: "local" });
    await expect(recordLandingVisit()).resolves.toBeUndefined();
    getBindings.mockResolvedValueOnce({
      marketingMetrics: {
        writeDataPoint: () => {
          throw new Error("synthetic");
        },
      },
      appEnv: "staging",
    });
    await expect(recordLandingVisit()).resolves.toBeUndefined();
    expect(points).toEqual([]);
    expect(log.mock.calls.map((c) => c[1])).toEqual(["marketing.metric.unavailable", "marketing.metric.unavailable", "marketing.metric.write_failed"]);
  });
});

describe("recordMarketing", () => {
  it("writes the waitlist counts with no address or ID", async () => {
    await recordMarketing({ name: "waitlist.joined", variant: "none" });
    await recordMarketing({ name: "waitlist.confirmed" });
    expect(points).toEqual([
      { indexes: ["waitlist.joined"], blobs: ["waitlist.joined", "staging", "none"], doubles: [1] },
      { indexes: ["waitlist.confirmed"], blobs: ["waitlist.confirmed", "staging", ""], doubles: [1] },
    ]);
  });
});
