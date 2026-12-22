import { describe, expect, it } from "vitest";
import { shareVisitFrom } from "./visit";

// The coarse client info in the share-link view log (SS-105): two short closed
// lists, whatever the request holds. Synthetic requests only.

const webkit = "AppleWebKit/537.36 (KHTML, like Gecko)";
const from = (userAgent: string | null, extra: Record<string, string> = {}) =>
  shareVisitFrom(new Headers({ ...(userAgent === null ? {} : { "user-agent": userAgent }), ...extra }));

describe("shareVisitFrom", () => {
  it.each([
    ["phone", "safari", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"],
    ["phone", "chrome", "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1"],
    ["phone", "chrome", `Mozilla/5.0 (Linux; Android 10; K) ${webkit} Chrome/120.0.0.0 Mobile Safari/537.36`],
    ["phone", "samsung", `Mozilla/5.0 (Linux; Android 10; K) ${webkit} SamsungBrowser/23.0 Chrome/115.0.0.0 Mobile Safari/537.36`],
    ["phone", "firefox", "Mozilla/5.0 (Android 14; Mobile; rv:120.0) Gecko/120.0 Firefox/120.0"],
    ["tablet", "chrome", `Mozilla/5.0 (Linux; Android 10; K) ${webkit} Chrome/120.0.0.0 Safari/537.36`],
    ["tablet", "safari", "Mozilla/5.0 (iPad; CPU OS 12_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/12.0 Mobile/15E148 Safari/604.1"],
    ["desktop", "edge", `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit} Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0`],
    ["desktop", "firefox", "Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0"],
    ["desktop", "other", `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${webkit} Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0`],
    ["other", "other", "SyntheticReader/1.0"],
    ["automated", "other", "WhatsApp/2.23.20.0"],
    ["automated", "other", "facebookexternalhit/1.1 Facebot Twitterbot/1.0"],
    ["automated", "other", null],
  ] as const)("%s, %s", (device, browser, userAgent) => {
    expect(from(userAgent)).toEqual({ device, browser, refresh: false });
  });

  it("passes on nothing else: no address, user agent, location, referrer or cookie", () => {
    const visit = from("Mozilla/5.0 (Synthetic; rv:1.0) Gecko/20100101 Firefox/1.0", {
      "x-forwarded-for": "192.0.2.7", "cf-connecting-ip": "192.0.2.7", "cf-ipcountry": "XX", cookie: "a=b", referer: "https://example.test/", "accept-language": "xx",
    });
    expect(visit).toEqual({ device: "other", browser: "firefox", refresh: false });
  });

  it("knows the open page's own refresh from someone opening the link", () => {
    const fetched = { "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" };
    expect(from("Firefox/1.0", fetched).refresh).toBe(true);
    expect(from("Firefox/1.0", { "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }).refresh).toBe(false);
    expect(from("Firefox/1.0", { ...fetched, "sec-fetch-site": "cross-site" }).refresh).toBe(false);
  });
});
