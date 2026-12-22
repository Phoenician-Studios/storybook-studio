// Link-preview fetchers whose user agent says none of "bot", "crawl" or
// "preview" are named one by one (Facebook, Meta, WhatsApp, Embedly, Iframely).
const automated =
  /bot|crawl|spider|slurp|preview|monitor|uptime|lighthouse|headless|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch|facebookexternalhit|facebookcatalog|meta-externalagent|whatsapp|embedly|iframely/i;

/**
 * Whether a user agent is a crawler, a link preview, an uptime check or a
 * scripted client, not a person's browser. One that sends none is automated
 * too. Shared by the landing page's counts (SS-48) and the share-link view
 * log (SS-105). Never store or log the user agent itself.
 */
export function isAutomatedClient(userAgent: string | null): boolean {
  return userAgent === null || userAgent === "" || automated.test(userAgent);
}
