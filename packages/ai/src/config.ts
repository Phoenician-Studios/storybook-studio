import { z } from "zod";

// Per-environment AI Gateway settings, read from the Worker's env (SS-34).
//
// Vars (wrangler.jsonc, per environment): AI_GATEWAY_ID, AI_ENABLED_PROVIDERS.
// Secrets (`wrangler secret put`, per environment; `.dev.vars` locally):
// AI_GATEWAY_ACCOUNT_ID and AI_GATEWAY_TOKEN. The account ID stays out of
// this public repo, like the rest of the Cloudflare identifiers.
//
// Any missing or malformed value gives `null`: the client is then
// unconfigured and refuses every call (fail closed).

export const deployedEnvironments = ["dev", "staging", "production"] as const;

export interface AiGatewayConfig {
  readonly appEnv: (typeof deployedEnvironments)[number];
  readonly accountId: string;
  readonly gatewayId: string;
  readonly token: string;
  /** Providers this environment allows. Empty by default. See providers.ts. */
  readonly enabledProviders: ReadonlySet<string>;
}

const envSchema = z.object({
  APP_ENV: z.enum(deployedEnvironments),
  AI_GATEWAY_ID: z.string().regex(/^[a-z0-9_]+(?:-[a-z0-9_]+)*$/),
  AI_GATEWAY_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/),
  AI_GATEWAY_TOKEN: z.string().min(20),
  AI_ENABLED_PROVIDERS: z.string().optional().default(""),
});

/**
 * The gateway config for this Worker, or null when AI is not configured here.
 * Each environment must use its own gateway (`storybook-studio-<APP_ENV>`), so
 * dev or staging traffic can never land in the production gateway's logs.
 * Local development has no gateway at all.
 */
export function readAiGatewayConfig(env: Readonly<Record<string, unknown>>): AiGatewayConfig | null {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) return null;
  const { APP_ENV, AI_GATEWAY_ID, AI_GATEWAY_ACCOUNT_ID, AI_GATEWAY_TOKEN, AI_ENABLED_PROVIDERS } = parsed.data;
  if (AI_GATEWAY_ID !== `storybook-studio-${APP_ENV}`) return null;
  const enabledProviders = new Set(
    AI_ENABLED_PROVIDERS.split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0),
  );
  return {
    appEnv: APP_ENV,
    accountId: AI_GATEWAY_ACCOUNT_ID,
    gatewayId: AI_GATEWAY_ID,
    token: AI_GATEWAY_TOKEN,
    enabledProviders,
  };
}
