import { recordMarketingMetric, type MarketingMetric } from "@storybook-studio/observability";
import { headers } from "next/headers";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";

// Landing page and waitlist counts (SS-48, docs/observability.md): written on
// the server to the MARKETING_METRICS dataset (Workers Analytics Engine). No
// script, pixel, cookie or beacon runs in the browser, and nothing about the
// visitor is stored: the request headers below are read to skip bots and
// prefetches, never written anywhere. Never throws.

/** Crawlers, link previews, uptime checks and scripted clients: not visitors. */
// Link-preview fetchers whose user agent says none of "bot", "crawl" or
// "preview" are named one by one (Facebook, Meta, WhatsApp, Embedly, Iframely).
const notAVisitor =
  /bot|crawl|spider|slurp|preview|monitor|uptime|lighthouse|headless|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch|facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp|embedly|iframely/i;

/** Whether a request for the landing page counts as a visit: a browser's own navigation, not a bot or a prefetch. */
export function isCountableVisit(request: Headers): boolean {
  if (request.get("next-router-prefetch") !== null) return false;
  const purpose = `${request.get("purpose") ?? ""} ${request.get("sec-purpose") ?? ""}`;
  if (/prefetch|prerender/i.test(purpose)) return false;
  const userAgent = request.get("user-agent") ?? "";
  return userAgent !== "" && !notAVisitor.test(userAgent);
}

/** Record one count to MARKETING_METRICS. A missing binding or a failure is a warning, never an error for the visitor. */
export async function recordMarketing(metric: MarketingMetric): Promise<void> {
  try {
    const { marketingMetrics, appEnv } = await getBindings();
    recordMarketingMetric(marketingMetrics, appEnv, metric, serverLog);
  } catch (error) {
    serverLog.log("warn", "marketing.metric.unavailable", { error: errorName(error) });
  }
}

/** Count a visit to the landing page (`landing.viewed`), unless it is a bot or a prefetch. */
export async function recordLandingVisit(): Promise<void> {
  let countable: boolean;
  try {
    countable = isCountableVisit(await headers());
  } catch (error) {
    serverLog.log("warn", "marketing.metric.unavailable", { error: errorName(error) });
    return;
  }
  // SS-46 sets the variant once the pricing test assigns one.
  if (countable) await recordMarketing({ name: "landing.viewed", variant: "none" });
}
