import { createDatabase, StaffAccountRefusedError } from "../../src/access";
import { CliConfigError, connect, webVar } from "../shared/d1";
import { parseStaffCliArgs, runStaffCliCommand, staffCliUsage, StaffCliUsageError } from "./cli";

// Entry point of the staff-account operator CLI (SS-171):
// `npm run staff-account -- ...`. Connects to the chosen environment's D1
// (../shared/d1.ts) and runs one command (cli.ts). See docs/staff-auth.md.

/** A safe one-line message. Never an error's own message from D1 or Wrangler (it could echo data). */
function explain(error: unknown): string {
  if (error instanceof StaffCliUsageError) return `${error.message}\n\n${staffCliUsage}`;
  if (error instanceof CliConfigError) return error.message;
  if (error instanceof StaffAccountRefusedError) {
    const why: Record<StaffAccountRefusedError["reason"], string> = {
      handle_taken: "that handle is taken (handles are never reused)",
      email_taken: "another staff account has that email",
      not_found: "no staff account has that handle",
      already_enrolled: "the account is already enrolled",
      disabled: "the account is disabled; remove it and create a new one",
      already_disabled: "the account is already disabled",
    };
    return `Refused: ${why[error.reason]}.`;
  }
  return `Failed: ${error instanceof Error ? error.name : "unknown error"}.`;
}

async function main(): Promise<number> {
  let cmd;
  try {
    cmd = parseStaffCliArgs(process.argv.slice(2));
  } catch (error) {
    console.error(explain(error));
    return 2;
  }
  let connection;
  try {
    // Locally, the D1 that `npm run dev` serves, so the enrollment link works there.
    connection = await connect(cmd.env, "staff-account", "web");
  } catch (error) {
    console.error(`Couldn't reach the ${cmd.env} database: ${error instanceof Error ? error.name : "unknown error"}. See docs/staff-auth.md.`);
    return 1;
  }
  try {
    const appUrl = cmd.env === "local" ? "http://localhost:3000" : webVar(cmd.env, "APP_URL");
    for (const line of await runStaffCliCommand(createDatabase(connection.db), cmd, appUrl)) console.log(line);
    return 0;
  } catch (error) {
    console.error(explain(error));
    return 1;
  } finally {
    await connection.dispose();
  }
}

process.exitCode = await main();
