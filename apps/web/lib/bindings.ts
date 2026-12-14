import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createDatabase, type D1Client, type Database, type MediaBucket, type MediaContext } from "@storybook-studio/db/access";
import type { AnalyticsDataset } from "@storybook-studio/observability";

// The one place in the app that reads Cloudflare bindings (ESLint allows
// getCloudflareContext here only). It hands the D1 database and the media
// context to the data-access functions in @storybook-studio/db/access, which
// check the policy layer; app code never uses the bindings itself.

export interface Bindings {
  readonly db: Database;
  readonly media: MediaContext;
  /** The ANALYTICS dataset (SS-35), for recordProductEvent. Undefined where it isn't bound. */
  readonly analytics: AnalyticsDataset | undefined;
  /** APP_ENV: local, dev, staging or production. */
  readonly appEnv: string;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDataset(value: unknown): value is AnalyticsDataset {
  return isObject(value) && typeof value.writeDataPoint === "function";
}

function isBucket(value: unknown): value is MediaBucket {
  return isObject(value) && typeof value.get === "function" && typeof value.put === "function";
}

/**
 * The request's bindings: DB (D1), MEDIA (the private R2 bucket), the
 * MEDIA_SIGNING_KEY secret and ANALYTICS (Analytics Engine, SS-35). A missing secret isn't an error here: the media
 * functions then refuse to issue or serve anything (MediaNotConfiguredError).
 */
export async function getBindings(): Promise<Bindings> {
  const { env } = await getCloudflareContext({ async: true });
  const raw: unknown = env;
  if (!isObject(raw) || !isObject(raw.DB) || !isBucket(raw.MEDIA)) {
    throw new Error("Cloudflare bindings DB and MEDIA are missing");
  }
  const signingSecret = typeof raw.MEDIA_SIGNING_KEY === "string" ? raw.MEDIA_SIGNING_KEY : undefined;
  return {
    db: createDatabase(raw.DB as D1Client),
    media: { bucket: raw.MEDIA, signingSecret },
    analytics: isDataset(raw.ANALYTICS) ? raw.ANALYTICS : undefined,
    appEnv: typeof raw.APP_ENV === "string" ? raw.APP_ENV : "local",
  };
}
