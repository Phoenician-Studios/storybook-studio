import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createDatabase, type D1Client, type Database, type MediaBucket, type MediaContext } from "@storybook-studio/db/access";
import type { AnalyticsDataset } from "@storybook-studio/observability";
import type { ImagesBinding } from "@/lib/paperDrawing/processor";

// The one place in the app that reads Cloudflare bindings (ESLint allows
// getCloudflareContext here only). It hands the D1 database and the media
// context to the data-access functions in @storybook-studio/db/access, which
// check the policy layer; app code never uses the bindings itself.

/** A Cloudflare Queues producer, as the app uses it: send one validated message. */
export interface QueueProducer {
  send(body: unknown): Promise<void>;
}

export interface Bindings {
  readonly db: Database;
  readonly media: MediaContext;
  /** The ANALYTICS dataset (SS-35), for recordProductEvent. Undefined where it isn't bound. */
  readonly analytics: AnalyticsDataset | undefined;
  /**
   * The SAFETY_METRICS dataset (SS-110), for recordReviewMetric: the
   * time-to-resolve safety metric, no IDs. Undefined where it isn't bound.
   */
  readonly safetyMetrics: AnalyticsDataset | undefined;
  /**
   * The MARKETING_METRICS dataset (SS-48), for recordMarketingMetric:
   * landing page and waitlist counts, no IDs. Undefined where it isn't bound.
   */
  readonly marketingMetrics: AnalyticsDataset | undefined;
  /**
   * PRINT_RENDER_QUEUE (SS-33): the print-render queue's producer, for the
   * parent's screen PDF (SS-104). Undefined where it isn't bound.
   */
  readonly printRenderQueue: QueueProducer | undefined;
  /**
   * AI_JOBS_QUEUE (SS-33): the ai-jobs queue's producer, for Magic Polish
   * requests (SS-83). Undefined where it isn't bound: then nothing is queued.
   */
  readonly aiJobsQueue: QueueProducer | undefined;
  /**
   * IMAGES (SS-74): the Cloudflare Images binding, for the paper-drawing
   * clean-up. Undefined where it isn't bound: then photo upload is off.
   */
  readonly images: ImagesBinding | undefined;
  /** APP_ENV: local, dev, staging or production. */
  readonly appEnv: string;
  /**
   * Raw settings for parent auth (SS-60), validated by parseParentAuthConfig:
   * APP_ENV and APP_URL (vars), BETTER_AUTH_SECRET and TURNSTILE_SECRET_KEY
   * (secrets). Never log these.
   */
  readonly authSettings: Readonly<Record<string, unknown>>;
  /**
   * Raw settings for staff auth (SS-171), validated by parseStaffAuthConfig:
   * APP_ENV and APP_URL (vars), STAFF_AUTH_SECRET and TURNSTILE_SECRET_KEY
   * (secrets), and BETTER_AUTH_SECRET only to check the two differ. Never log these.
   */
  readonly staffAuthSettings: Readonly<Record<string, unknown>>;
  /** TURNSTILE_SITE_KEY (a public var): the widget's site key, for the sign-up and sign-in pages. */
  readonly turnstileSiteKey: string | undefined;
  /**
   * Raw settings for the AI client (SS-82), validated by readAiGatewayConfig
   * and createFlagEvaluatorFromEnv: APP_ENV, AI_GATEWAY_ID and
   * AI_ENABLED_PROVIDERS (vars), AI_GATEWAY_ACCOUNT_ID, AI_GATEWAY_TOKEN and
   * FLAG_CONTEXT_SECRET (secrets). Never log these.
   */
  readonly aiSettings: Readonly<Record<string, unknown>>;
  /**
   * Raw settings for feature flags (SS-169), read by flagshipProviderFromEnv
   * and createFlagEvaluatorFromEnv: APP_ENV (var), FLAG_CONTEXT_SECRET
   * (secret) and FLAGS (the Cloudflare Flagship binding; where it's missing,
   * every flag is off). Never log these.
   */
  readonly flagSettings: Readonly<Record<string, unknown>>;
  /**
   * Raw settings for account email (SS-170), read by emailSenderFor
   * (lib/email.ts): APP_ENV (var), PLUNK_SECRET_KEY and EMAIL_FROM
   * (secrets). Never log these.
   */
  readonly emailSettings: Readonly<Record<string, unknown>>;
  /**
   * Raw settings for the waitlist (SS-45), validated by parseWaitlistConfig:
   * APP_ENV, APP_URL and WAITLIST_OPEN (vars) and TURNSTILE_SECRET_KEY
   * (secret). Never log these.
   */
  readonly waitlistSettings: Readonly<Record<string, unknown>>;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isDataset(value: unknown): value is AnalyticsDataset {
  return isObject(value) && typeof value.writeDataPoint === "function";
}

function isProducer(value: unknown): value is QueueProducer {
  return isObject(value) && typeof value.send === "function";
}

function isImages(value: unknown): value is ImagesBinding {
  return isObject(value) && typeof value.input === "function";
}

function isBucket(value: unknown): value is MediaBucket {
  return isObject(value) && typeof value.get === "function" && typeof value.put === "function";
}

/**
 * The request's bindings: DB (D1), MEDIA (the private R2 bucket), the
 * MEDIA_SIGNING_KEY secret, ANALYTICS (Analytics Engine, SS-35), SAFETY_METRICS
 * (Analytics Engine, SS-110), MARKETING_METRICS (Analytics Engine, SS-48) and the
 * parent-auth settings (SS-60). A missing secret isn't an error here: the media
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
    safetyMetrics: isDataset(raw.SAFETY_METRICS) ? raw.SAFETY_METRICS : undefined,
    marketingMetrics: isDataset(raw.MARKETING_METRICS) ? raw.MARKETING_METRICS : undefined,
    printRenderQueue: isProducer(raw.PRINT_RENDER_QUEUE) ? raw.PRINT_RENDER_QUEUE : undefined,
    aiJobsQueue: isProducer(raw.AI_JOBS_QUEUE) ? raw.AI_JOBS_QUEUE : undefined,
    images: isImages(raw.IMAGES) ? raw.IMAGES : undefined,
    appEnv: typeof raw.APP_ENV === "string" ? raw.APP_ENV : "local",
    authSettings: {
      APP_ENV: raw.APP_ENV,
      APP_URL: raw.APP_URL,
      BETTER_AUTH_SECRET: raw.BETTER_AUTH_SECRET,
      TURNSTILE_SECRET_KEY: raw.TURNSTILE_SECRET_KEY,
      GOOGLE_CLIENT_ID: raw.GOOGLE_CLIENT_ID,
      GOOGLE_CLIENT_SECRET: raw.GOOGLE_CLIENT_SECRET,
    },
    staffAuthSettings: {
      APP_ENV: raw.APP_ENV,
      APP_URL: raw.APP_URL,
      STAFF_AUTH_SECRET: raw.STAFF_AUTH_SECRET,
      TURNSTILE_SECRET_KEY: raw.TURNSTILE_SECRET_KEY,
      BETTER_AUTH_SECRET: raw.BETTER_AUTH_SECRET,
    },
    aiSettings: {
      APP_ENV: raw.APP_ENV,
      AI_GATEWAY_ID: raw.AI_GATEWAY_ID,
      AI_ENABLED_PROVIDERS: raw.AI_ENABLED_PROVIDERS,
      AI_DEMO_PROVIDERS: raw.AI_DEMO_PROVIDERS,
      AI_GATEWAY_ACCOUNT_ID: raw.AI_GATEWAY_ACCOUNT_ID,
      AI_GATEWAY_TOKEN: raw.AI_GATEWAY_TOKEN,
      FLAG_CONTEXT_SECRET: raw.FLAG_CONTEXT_SECRET,
    },
    flagSettings: {
      APP_ENV: raw.APP_ENV,
      FLAG_CONTEXT_SECRET: raw.FLAG_CONTEXT_SECRET,
      FLAGS: raw.FLAGS,
    },
    emailSettings: {
      APP_ENV: raw.APP_ENV,
      PLUNK_SECRET_KEY: raw.PLUNK_SECRET_KEY,
      EMAIL_FROM: raw.EMAIL_FROM,
    },
    waitlistSettings: {
      APP_ENV: raw.APP_ENV,
      APP_URL: raw.APP_URL,
      TURNSTILE_SECRET_KEY: raw.TURNSTILE_SECRET_KEY,
      WAITLIST_OPEN: raw.WAITLIST_OPEN,
    },
    turnstileSiteKey: typeof raw.TURNSTILE_SITE_KEY === "string" && raw.TURNSTILE_SITE_KEY !== "" ? raw.TURNSTILE_SITE_KEY : undefined,
  };
}
