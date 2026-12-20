import { z } from "zod";

// Per-environment AI Gateway settings, read from the Worker's env (SS-34).
//
// Vars (wrangler.jsonc, per environment): AI_GATEWAY_ID, AI_ENABLED_PROVIDERS
// and AI_DEMO_PROVIDERS (SS-199: demo mode, dev and staging only; ignored in
// production, see providers.ts).
// Secrets (`wrangler secret put`, per environment; `.dev.vars` locally):
// AI_GATEWAY_ACCOUNT_ID and AI_GATEWAY_TOKEN. The account ID stays out of
// this public repo, like the rest of the Cloudflare identifiers.
//
// Any missing or malformed value gives `null`: the client is then
// unconfigured and refuses every call (fail closed).

export const deployedEnvironments = ["dev", "staging", "production"] as const;
export type DeployedEnvironment = (typeof deployedEnvironments)[number];

/**
 * The only environments where demo mode can exist (SS-199, owner decision
 * 2026-12-20): synthetic drawings and test accounts only. Production is not
 * on this list and must never be added to it.
 */
export const demoEnvironments = ["dev", "staging"] as const satisfies readonly DeployedEnvironment[];

export function isDemoEnvironment(appEnv: string): boolean {
  return (demoEnvironments as readonly string[]).includes(appEnv);
}

export interface AiGatewayConfig {
  readonly appEnv: DeployedEnvironment;
  readonly accountId: string;
  readonly gatewayId: string;
  readonly token: string;
  /** Providers this environment allows. Empty by default. See providers.ts. */
  readonly enabledProviders: ReadonlySet<string>;
  /**
   * Demo mode (SS-199): providers whose terms aren't signed that this
   * environment may still call, with synthetic data only. Always empty in
   * production, whatever AI_DEMO_PROVIDERS says. See providers.ts.
   */
  readonly demoProviders: ReadonlySet<string>;
}

const envSchema = z.object({
  APP_ENV: z.enum(deployedEnvironments),
  AI_GATEWAY_ID: z.string().regex(/^[a-z0-9_]+(?:-[a-z0-9_]+)*$/),
  AI_GATEWAY_ACCOUNT_ID: z.string().regex(/^[0-9a-f]{32}$/),
  AI_GATEWAY_TOKEN: z.string().min(20),
  AI_ENABLED_PROVIDERS: z.string().optional().default(""),
  AI_DEMO_PROVIDERS: z.string().optional().default(""),
});

function providerList(value: string): ReadonlySet<string> {
  return new Set(
    value
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0),
  );
}

/**
 * The gateway config for this Worker, or null when AI is not configured here.
 * Each environment must use its own gateway (`storybook-studio-<APP_ENV>`), so
 * dev or staging traffic can never land in the production gateway's logs.
 * Local development has no gateway at all.
 */
export function readAiGatewayConfig(env: Readonly<Record<string, unknown>>): AiGatewayConfig | null {
  const parsed = envSchema.safeParse(env);
  if (!parsed.success) return null;
  const { APP_ENV, AI_GATEWAY_ID, AI_GATEWAY_ACCOUNT_ID, AI_GATEWAY_TOKEN, AI_ENABLED_PROVIDERS, AI_DEMO_PROVIDERS } = parsed.data;
  if (AI_GATEWAY_ID !== `storybook-studio-${APP_ENV}`) return null;
  const enabledProviders = providerList(AI_ENABLED_PROVIDERS);
  // Production never reads the demo list (SS-199): a value set there by
  // mistake changes nothing. providers.ts checks the environment again.
  const demoProviders = isDemoEnvironment(APP_ENV) ? providerList(AI_DEMO_PROVIDERS) : new Set<string>();
  return {
    appEnv: APP_ENV,
    accountId: AI_GATEWAY_ACCOUNT_ID,
    gatewayId: AI_GATEWAY_ID,
    token: AI_GATEWAY_TOKEN,
    enabledProviders,
    demoProviders,
  };
}
