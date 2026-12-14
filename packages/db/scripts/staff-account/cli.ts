import { staffAuthPeriods } from "@storybook-studio/policy";
import { parseArgs } from "node:util";
import { z } from "zod";
import {
  createStaffAccount,
  disableStaffAccount,
  isActiveStaffHandle,
  listStaffAccounts,
  removeStaffAccount,
  resetStaffEnrollment,
  staffHandlePattern,
  type Database,
  type StaffEnrollmentLink,
} from "../../src/access";
import { cliEnvs } from "../shared/d1";

// The staff-account operator CLI (SS-171): the only way to create a staff
// account (there is no staff sign-up in the app). Argument parsing and the
// commands, kept apart from the connection (main.ts) so they can be tested
// on a local D1. Changes are a dry run unless --apply is given; on
// production they also need --confirm-env production. Output holds handles,
// statuses and dates, and for create and reset-enrollment the one-time
// enrollment link, which goes to the new staff member only. Never a
// password, TOTP secret or recovery code: the operator never sees them.

const handle = z.string().regex(staffHandlePattern, "handles are 3-32 lowercase letters, digits and dashes, starting with a letter; never a name or an email");
const common = { env: z.enum(cliEnvs), operator: handle };
const change = { apply: z.boolean(), confirmEnv: z.string().optional() };

export const staffCliCommand = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("list"), ...common }),
  z.strictObject({ command: z.literal("create"), ...common, handle, email: z.email().max(254), ...change }),
  z.strictObject({ command: z.literal("reset-enrollment"), ...common, handle, ...change }),
  z.strictObject({ command: z.literal("disable"), ...common, handle, ...change }),
  z.strictObject({ command: z.literal("remove"), ...common, handle, ...change }),
]);

export type StaffCliCommand = z.infer<typeof staffCliCommand>;

export class StaffCliUsageError extends Error {
  override readonly name = "StaffCliUsageError";
}

export const staffCliUsage = `Usage: npm run staff-account -- <command> --env <local|dev|staging|production> --operator <your-handle> [options]

  list                                      Every staff account: handle, role, status, last sign-in
  create --handle <h> --email <work-email> [--apply]
                                            A new admin account and its one-time enrollment link (${staffAuthPeriods.enrollmentHours} hours)
  reset-enrollment --handle <h> [--apply]   A new enrollment link; ends the old password, TOTP and sessions at once
  disable --handle <h> [--apply]            Stop sign-in now and end every session; deleted ${staffAuthPeriods.inactiveAccountDays} days later
  remove --handle <h> [--apply]             Delete the account now

Changes only print what they would do unless --apply is given. On production they also need --confirm-env production.
--operator must be your own active staff handle, except to create the first account of an environment.
See docs/staff-auth.md.`;

const optionsFor: Record<string, readonly string[]> = {
  list: ["env", "operator"],
  create: ["env", "operator", "handle", "email", "apply", "confirm-env"],
  "reset-enrollment": ["env", "operator", "handle", "apply", "confirm-env"],
  disable: ["env", "operator", "handle", "apply", "confirm-env"],
  remove: ["env", "operator", "handle", "apply", "confirm-env"],
};

/** Parse argv (without node and the script) into a validated command. Throws StaffCliUsageError. */
export function parseStaffCliArgs(argv: readonly string[]): StaffCliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        env: { type: "string" },
        operator: { type: "string" },
        handle: { type: "string" },
        email: { type: "string" },
        apply: { type: "boolean", default: false },
        "confirm-env": { type: "string" },
      },
    });
  } catch (error) {
    throw new StaffCliUsageError(error instanceof Error ? error.message : "invalid arguments");
  }
  const [command, ...rest] = parsed.positionals;
  if (rest.length > 0) throw new StaffCliUsageError(`unexpected argument: ${rest[0]}`);
  const v = parsed.values;
  const allowed = command ? optionsFor[command] : undefined;
  if (allowed) {
    const given = Object.entries(v)
      .filter(([key, value]) => value !== undefined && !(key === "apply" && value === false))
      .map(([key]) => key);
    const stray = given.find((key) => !allowed.includes(key));
    if (stray) throw new StaffCliUsageError(`--${stray} doesn't apply to ${command}`);
  }
  const raw: Record<string, unknown> = { command, env: v.env, operator: v.operator };
  if (command !== "list") {
    raw.handle = v.handle;
    raw.apply = v.apply;
    if (v["confirm-env"] !== undefined) raw.confirmEnv = v["confirm-env"];
  }
  if (command === "create") raw.email = v.email;
  const result = staffCliCommand.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join(".") || "command";
    throw new StaffCliUsageError(issue?.message && !issue.message.startsWith("Invalid") ? `--${field}: ${issue.message}` : `invalid or missing ${field}`);
  }
  const cmd = result.data;
  if (cmd.command !== "list" && cmd.apply && cmd.env === "production" && cmd.confirmEnv !== "production") {
    throw new StaffCliUsageError("changing a staff account on production needs --confirm-env production");
  }
  return cmd;
}

/**
 * The operator must be an active staff account in the environment, so every
 * change names a real person on the roster. The one exception: while the
 * environment has no active staff account, the first one can be created.
 * Like the legal-hold CLI, this checks the roster; the real gate is the D1
 * credentials needed to run it at all.
 */
export async function checkOperator(db: Database, cmd: StaffCliCommand): Promise<"active" | "bootstrap"> {
  if (await isActiveStaffHandle(db, cmd.operator)) return "active";
  const accounts = await listStaffAccounts(db);
  if (cmd.command === "create" && !accounts.some((a) => a.status === "active")) return "bootstrap";
  throw new StaffCliUsageError(`--operator ${cmd.operator} isn't an active staff account in this environment`);
}

function day(d: Date | null): string {
  return d ? d.toISOString().slice(0, 16).replace("T", " ") : "never";
}

/** The enrollment link to hand to the new staff member, out of band (not email: there is no sender). */
export function enrollmentUrl(appUrl: string | undefined, link: StaffEnrollmentLink): string {
  const path = `/admin/enroll#${link.token}`;
  return appUrl ? `${new URL(appUrl).origin}${path}` : `<APP_URL>${path}`;
}

/** Run one command. Returns the lines to print. Errors from the data-access layer propagate. */
export async function runStaffCliCommand(db: Database, cmd: StaffCliCommand, appUrl: string | undefined, now: number = Date.now()): Promise<string[]> {
  const operator = await checkOperator(db, cmd);
  const note = operator === "bootstrap" ? [`Note: ${cmd.env} has no active staff account yet; this creates the first one.`] : [];
  const linkLines = (link: StaffEnrollmentLink) => [
    `Enrollment link for ${link.handle}, valid until ${day(link.expiresAt)} UTC, once:`,
    `  ${enrollmentUrl(appUrl, link)}`,
    "Give it only to that person (in person or a direct message, never a shared channel or ticket). They set the password and the authenticator app there.",
  ];
  switch (cmd.command) {
    case "list": {
      const accounts = await listStaffAccounts(db);
      if (accounts.length === 0) return ["No staff accounts."];
      return accounts.map((a) => `${a.handle}  ${a.role}  ${a.status}  last sign-in ${day(a.lastSignedInAt)}${a.disabledAt ? `  disabled ${day(a.disabledAt)}` : ""}`);
    }
    case "create": {
      if (!cmd.apply) return [...note, `Dry run (${cmd.env}): would create admin ${cmd.handle} and an enrollment link.`, "Run again with --apply to make the change."];
      const link = await createStaffAccount(db, { handle: cmd.handle, email: cmd.email, operator: cmd.operator }, now);
      return [...note, `Created (${cmd.env}): admin ${link.handle}.`, ...linkLines(link)];
    }
    case "reset-enrollment": {
      if (!cmd.apply) {
        return [`Dry run (${cmd.env}): would end ${cmd.handle}'s password, TOTP and sessions now and issue a new enrollment link.`, "Run again with --apply to make the change."];
      }
      const link = await resetStaffEnrollment(db, { handle: cmd.handle, operator: cmd.operator }, now);
      return [`Reset (${cmd.env}): ${link.handle} must enroll again.`, ...linkLines(link)];
    }
    case "disable": {
      if (!cmd.apply) return [`Dry run (${cmd.env}): would disable ${cmd.handle} and end every session now.`, "Run again with --apply to make the change."];
      await disableStaffAccount(db, { handle: cmd.handle, operator: cmd.operator }, now);
      return [`Disabled (${cmd.env}): ${cmd.handle}. Deleted automatically in ${staffAuthPeriods.inactiveAccountDays} days, or now with remove.`];
    }
    case "remove": {
      if (!cmd.apply) return [`Dry run (${cmd.env}): would delete ${cmd.handle} now.`, "Run again with --apply to make the change."];
      await removeStaffAccount(db, { handle: cmd.handle, operator: cmd.operator }, now);
      return [`Removed (${cmd.env}): ${cmd.handle}.`];
    }
  }
}
