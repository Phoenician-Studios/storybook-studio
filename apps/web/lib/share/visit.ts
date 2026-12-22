import type { ShareViewBrowser, ShareViewDevice, ShareVisit } from "@storybook-studio/db/access";
import { isAutomatedClient } from "@/lib/automatedClient";

// What the share-link view log keeps about a request (SS-105,
// docs/share-links.md): the kind of device and the browser family, from two
// short closed lists. The headers are read here and go nowhere else: no IP
// address, user agent, location or cookie is read, stored or logged.

/**
 * Coarse on purpose, and sometimes wrong: an iPad's Safari says it is a Mac,
 * so it counts as a desktop. Telling them apart would take a script on the page.
 */
function deviceOf(userAgent: string): ShareViewDevice {
  if (/iPad|Tablet|Android(?!.*Mobile)/i.test(userAgent)) return "tablet";
  if (/iPhone|iPod|Mobile|Android/i.test(userAgent)) return "phone";
  if (/Windows NT|Macintosh|X11|CrOS/i.test(userAgent)) return "desktop";
  return "other";
}

/** Order matters: Edge, Samsung Internet and Opera all say "Chrome" too, and nearly everything says "Safari". */
function browserOf(userAgent: string): ShareViewBrowser {
  if (/\bEdg(e|A|iOS)?\//.test(userAgent)) return "edge";
  if (/SamsungBrowser\//.test(userAgent)) return "samsung";
  if (/\bOPR\/|\bOPiOS\//.test(userAgent)) return "other";
  if (/Firefox\/|FxiOS\//.test(userAgent)) return "firefox";
  if (/Chrome\/|CriOS\//.test(userAgent)) return "chrome";
  if (/Version\/.*Safari\//.test(userAgent)) return "safari";
  return "other";
}

/**
 * The open page asking for fresh picture URLs (`router.refresh()`), by the
 * headers browsers set themselves on a page's own fetch. Next.js hides its
 * own headers from pages. A browser too old to send them counts as a view.
 */
function isPageRefresh(request: Headers): boolean {
  return request.get("sec-fetch-site") === "same-origin" && request.get("sec-fetch-mode") === "cors" && request.get("sec-fetch-dest") === "empty";
}

export function shareVisitFrom(request: Headers): ShareVisit {
  const userAgent = request.get("user-agent");
  const refresh = isPageRefresh(request);
  if (userAgent === null || isAutomatedClient(userAgent)) return { device: "automated", browser: "other", refresh };
  return { device: deviceOf(userAgent), browser: browserOf(userAgent), refresh };
}
