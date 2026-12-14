import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import type { D1Client } from "../../src/access";

// The D1 connection for the staff CLIs (legal-hold SS-167, staff-account
// SS-171). Never takes a database ID by hand:
//
// - local: a local D1. `db` (the default) is the one `npm run db:migrate:local`
//   set up (packages/db/.wrangler); `web` is the one `next dev` serves
//   (apps/web/.wrangler), for tools whose result you then use in the app.
// - dev, staging, production: that environment's D1, as named in apps/web/wrangler.jsonc,
//   through Wrangler's remote bindings. Needs Cloudflare credentials with D1
//   access to the account (`wrangler login`, or CLOUDFLARE_API_TOKEN).

export const cliEnvs = ["local", "dev", "staging", "production"] as const;
export type CliEnv = (typeof cliEnvs)[number];

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const webConfig = path.resolve(packageDir, "..", "..", "apps", "web", "wrangler.jsonc");

interface D1Like {
  prepare(sql: string): unknown;
}

export class CliConfigError extends Error {
  override readonly name = "CliConfigError";
}

/** A var of the web app's environment (apps/web/wrangler.jsonc), or undefined. Vars only, never secrets. */
export function webVar(env: CliEnv, name: string): string | undefined {
  if (env === "local") return undefined;
  const config = unstable_readConfig({ config: webConfig, env });
  const value = (config.vars as Record<string, unknown> | undefined)?.[name];
  return typeof value === "string" ? value : undefined;
}

export async function connect(
  env: CliEnv,
  name: string,
  localState: "db" | "web" = "db",
): Promise<{ db: D1Client; dispose: () => Promise<void> }> {
  if (env === "local") {
    // Both local configs name the same placeholder database, so either state directory works with this config.
    const stateRoot = localState === "web" ? path.resolve(packageDir, "..", "..", "apps", "web") : packageDir;
    const proxy = await getPlatformProxy<{ DB: D1Like }>({
      configPath: path.join(packageDir, "wrangler.jsonc"),
      persist: { path: path.join(stateRoot, ".wrangler", "state", "v3") },
    });
    return { db: proxy.env.DB as D1Client, dispose: () => proxy.dispose() };
  }
  const config = unstable_readConfig({ config: webConfig, env });
  const binding = config.d1_databases.find((d) => d.binding === "DB");
  if (!binding?.database_id || !binding.database_name) throw new CliConfigError(`apps/web/wrangler.jsonc has no DB binding for ${env}`);
  // A throwaway config with only that one binding, marked remote.
  const dir = mkdtempSync(path.join(tmpdir(), `${name}-`));
  const configPath = path.join(dir, "wrangler.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      name: `${name}-cli`,
      compatibility_date: "2026-12-01",
      d1_databases: [{ binding: "DB", database_name: binding.database_name, database_id: binding.database_id, remote: true }],
    }),
  );
  try {
    const proxy = await getPlatformProxy<{ DB: D1Like }>({ configPath, persist: false, remoteBindings: true });
    return {
      db: proxy.env.DB as D1Client,
      dispose: async () => {
        await proxy.dispose();
        rmSync(dir, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
