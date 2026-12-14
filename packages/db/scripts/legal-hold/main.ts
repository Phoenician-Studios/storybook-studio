import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getPlatformProxy, unstable_readConfig } from "wrangler";
import { AccessDeniedError, createDatabase, InvalidInputError, LegalHoldRefusedError, type D1Client } from "../../src/access";
import { CliUsageError, parseCliArgs, runCliCommand, usage, type CliEnv } from "./cli";

// Entry point of the staff legal-hold CLI (SS-167): `npm run legal-hold -- ...`.
// Connects to the chosen environment's D1 and runs one command through the
// data-access layer (cli.ts). See docs/legal-hold.md.
//
// - local: the local D1 that `npm run db:migrate:local` set up (packages/db/.wrangler).
// - dev, staging, production: that environment's D1, as named in apps/web/wrangler.jsonc,
//   through Wrangler's remote bindings. Needs Cloudflare credentials with D1
//   access to the account (`wrangler login`, or CLOUDFLARE_API_TOKEN); no
//   database ID is typed by hand.
//
// Output and errors hold IDs, codes and dates only: never child content.

const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
const webConfig = path.resolve(packageDir, "..", "..", "apps", "web", "wrangler.jsonc");

interface D1Like {
  prepare(sql: string): unknown;
}

async function connect(env: CliEnv): Promise<{ db: D1Client; dispose: () => Promise<void> }> {
  if (env === "local") {
    const proxy = await getPlatformProxy<{ DB: D1Like }>({
      configPath: path.join(packageDir, "wrangler.jsonc"),
      persist: { path: path.join(packageDir, ".wrangler", "state", "v3") },
    });
    return { db: proxy.env.DB as D1Client, dispose: () => proxy.dispose() };
  }
  const config = unstable_readConfig({ config: webConfig, env });
  const binding = config.d1_databases.find((d) => d.binding === "DB");
  if (!binding?.database_id || !binding.database_name) throw new CliUsageError(`apps/web/wrangler.jsonc has no DB binding for ${env}`);
  // A throwaway config with only that one binding, marked remote.
  const dir = mkdtempSync(path.join(tmpdir(), "legal-hold-"));
  const configPath = path.join(dir, "wrangler.json");
  writeFileSync(
    configPath,
    JSON.stringify({
      name: "legal-hold-cli",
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

/** A safe one-line message for staff. Never an error's own message from D1 or Wrangler (it could echo data). */
function explain(error: unknown): string {
  if (error instanceof CliUsageError) return `${error.message}\n\n${usage}`;
  if (error instanceof AccessDeniedError) return `Refused by the policy (${error.reason}).`;
  if (error instanceof LegalHoldRefusedError) {
    const why: Record<LegalHoldRefusedError["reason"], string> = {
      expiry_too_soon: "the expiry is before the code's legal minimum, or not later than the current expiry (to shorten a hold, clear it)",
      expiry_too_far: "the expiry is more than 2 years away; set a nearer one and extend it later",
      not_held: "the family has no active hold with that reason code",
      too_early: "the code's legal minimum hasn't passed, and that clear reason can't end it early",
      conflict: "the hold changed while this ran; run show and try again",
    };
    return `Refused: ${why[error.reason]}.`;
  }
  if (error instanceof InvalidInputError) return `Invalid ${error.field}.`;
  return `Failed: ${error instanceof Error ? error.name : "unknown error"}.`;
}

async function main(): Promise<number> {
  let cmd;
  try {
    cmd = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(explain(error));
    return 2;
  }
  let connection;
  try {
    connection = await connect(cmd.env);
  } catch (error) {
    console.error(`Couldn't reach the ${cmd.env} database: ${error instanceof Error ? error.name : "unknown error"}. See docs/legal-hold.md.`);
    return 1;
  }
  try {
    for (const line of await runCliCommand(createDatabase(connection.db), cmd)) console.log(line);
    return 0;
  } catch (error) {
    console.error(explain(error));
    return 1;
  } finally {
    await connection.dispose();
  }
}

process.exitCode = await main();
