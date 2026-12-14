import { AccessDeniedError, createDatabase, InvalidInputError, LegalHoldRefusedError } from "../../src/access";
import { connect, CliConfigError } from "../shared/d1";
import { CliUsageError, parseCliArgs, runCliCommand, usage } from "./cli";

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
// The connection is ../shared/d1.ts.

/** A safe one-line message for staff. Never an error's own message from D1 or Wrangler (it could echo data). */
function explain(error: unknown): string {
  if (error instanceof CliUsageError) return `${error.message}\n\n${usage}`;
  if (error instanceof CliConfigError) return error.message;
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
    connection = await connect(cmd.env, "legal-hold");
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
