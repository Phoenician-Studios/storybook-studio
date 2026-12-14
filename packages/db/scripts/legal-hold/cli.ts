import { legalHoldTerms, type AdminActor } from "@storybook-studio/policy";
import { parseArgs } from "node:util";
import { cliEnvs } from "../shared/d1";
import { z } from "zod";
import {
  clearLegalHold,
  getFamilyLegalHolds,
  isActiveStaffHandle,
  legalHoldReasonCode,
  legalHoldStaffClearReason,
  listActiveLegalHolds,
  listStaffAccounts,
  setLegalHold,
  type Database,
  type LegalHoldView,
} from "../../src/access";

// The staff legal-hold CLI (SS-167): argument parsing and the commands, kept
// apart from the connection (main.ts) so they can be tested on a local D1.
// Every command goes through the data-access layer as a staff (admin) actor,
// so the policy decides, as for any other caller. The CLI has no staff
// sign-in of its own (that is the web app's, SS-171): who may run this is whoever holds Cloudflare credentials
// with D1 access to the environment (docs/legal-hold.md); `--staff` records
// which staff member it was. Since SS-171 the handle must be an active staff
// account in that environment (`checkStaffHandle`), which catches a mistyped
// or made-up handle; it still doesn't prove who is typing. Output holds IDs,
// codes and dates only.

export { cliEnvs, type CliEnv } from "../shared/d1";

/** A staff handle from the staff roster: short, lowercase, never a name or an email. */
export const staffIdPattern = /^[a-z][a-z0-9-]{2,31}$/;
const staffId = z.string().regex(staffIdPattern, "--staff must be a staff handle (lowercase letters, digits and dashes, 3-32 characters), never a name or email");
const familyId = z.string().trim().min(1).max(64);
const expiryDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "--expires must be a date, YYYY-MM-DD")
  // Date rolls 2031-02-30 over to March: only a date that reads back the same is real.
  .refine((s) => {
    const d = new Date(`${s}T00:00:00.000Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(s);
  }, "--expires must be a real date")
  // The end of that day (UTC), so the hold covers the whole date staff name.
  .transform((s) => new Date(`${s}T23:59:59.999Z`));

const common = { env: z.enum(cliEnvs), staff: staffId };

export const cliCommand = z.discriminatedUnion("command", [
  z.strictObject({ command: z.literal("show"), ...common, family: familyId }),
  z.strictObject({ command: z.literal("list"), ...common }),
  z.strictObject({
    command: z.literal("set"),
    ...common,
    family: familyId,
    reason: legalHoldReasonCode,
    expires: expiryDate.optional(),
    apply: z.boolean(),
    confirmEnv: z.string().optional(),
  }),
  z.strictObject({
    command: z.literal("clear"),
    ...common,
    family: familyId,
    reason: legalHoldReasonCode,
    clearReason: legalHoldStaffClearReason,
    apply: z.boolean(),
    confirmEnv: z.string().optional(),
  }),
]);

export type CliCommand = z.infer<typeof cliCommand>;

export class CliUsageError extends Error {
  override readonly name = "CliUsageError";
}

export const usage = `Usage: npm run legal-hold -- <command> --env <local|dev|staging|production> --staff <staff-handle> [options]

  show  --family <family-id>                 A family's active holds and their history
  list                                       Every active hold, soonest expiry first
  set   --family <id> --reason <code> [--expires YYYY-MM-DD] [--apply]
                                             Put a family on hold, or extend its hold with that code
  clear --family <id> --reason <code> --clear-reason <set_in_error|matter_closed|released_by_authority> [--apply]
                                             End a hold early

Reason codes: ${Object.keys(legalHoldTerms).join(", ")}
set and clear only print the change unless --apply is given. On production they also need --confirm-env production.
See docs/legal-hold.md.`;

/** Parse argv (without node and the script) into a validated command. Throws CliUsageError. */
export function parseCliArgs(argv: readonly string[]): CliCommand {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      strict: true,
      options: {
        env: { type: "string" },
        staff: { type: "string" },
        family: { type: "string" },
        reason: { type: "string" },
        expires: { type: "string" },
        "clear-reason": { type: "string" },
        apply: { type: "boolean", default: false },
        "confirm-env": { type: "string" },
      },
    });
  } catch (error) {
    throw new CliUsageError(error instanceof Error ? error.message : "invalid arguments");
  }
  const [command, ...rest] = parsed.positionals;
  if (rest.length > 0) throw new CliUsageError(`unexpected argument: ${rest[0]}`);
  const v = parsed.values;
  const raw: Record<string, unknown> = { command, env: v.env, staff: v.staff };
  if (command !== "list") raw.family = v.family;
  if (command === "set" || command === "clear") {
    raw.reason = v.reason;
    raw.apply = v.apply;
    if (v["confirm-env"] !== undefined) raw.confirmEnv = v["confirm-env"];
  }
  if (command === "set" && v.expires !== undefined) raw.expires = v.expires;
  if (command === "clear") raw.clearReason = v["clear-reason"];
  // Options that don't belong to the command are refused, not ignored.
  const allowed: Record<string, readonly string[]> = {
    show: ["env", "staff", "family"],
    list: ["env", "staff"],
    set: ["env", "staff", "family", "reason", "expires", "apply", "confirm-env"],
    clear: ["env", "staff", "family", "reason", "clear-reason", "apply", "confirm-env"],
  };
  const given = Object.entries(v)
    .filter(([key, value]) => value !== undefined && !(key === "apply" && value === false))
    .map(([key]) => key);
  const stray = command && allowed[command] ? given.filter((key) => !allowed[command]?.includes(key)) : [];
  if (stray.length > 0) throw new CliUsageError(`--${stray[0]} doesn't apply to ${command}`);

  const result = cliCommand.safeParse(raw);
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path.join(".") || "command";
    throw new CliUsageError(issue?.message && !issue.message.startsWith("Invalid") ? issue.message : `invalid or missing ${field}`);
  }
  const cmd = result.data;
  if ((cmd.command === "set" || cmd.command === "clear") && cmd.apply && cmd.env === "production" && cmd.confirmEnv !== "production") {
    throw new CliUsageError("changing a hold on production needs --confirm-env production");
  }
  return cmd;
}

/** The staff actor for a run. Built from the validated --staff handle only. */
export function staffActor(cmd: CliCommand): AdminActor {
  return { kind: "admin", staffId: cmd.staff };
}

function day(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function holdLine(h: LegalHoldView): string {
  return `${h.familyId}  ${h.reasonCode}  set ${day(h.setAt)} by ${h.setBy}  expires ${day(h.expiresAt)}`;
}

/** Printed when the environment has no staff accounts yet, so the handle can't be checked. */
export const noRosterWarning =
  "Warning: this environment has no staff accounts yet, so --staff wasn't checked. Create yours with npm run staff-account (docs/staff-auth.md).";

/**
 * Check `--staff` against the environment's staff accounts (SS-171). Refuses
 * a handle that isn't an active (enrolled, not disabled) staff account. While
 * the environment has no staff accounts at all, the run goes ahead with a
 * warning, so a hold can still be set where staff sign-in isn't deployed.
 */
export async function checkStaffHandle(db: Database, handle: string): Promise<"active" | "no_roster"> {
  if (await isActiveStaffHandle(db, handle)) return "active";
  if ((await listStaffAccounts(db)).length === 0) return "no_roster";
  throw new CliUsageError(`--staff ${handle} isn't an active staff account in this environment (npm run staff-account -- list)`);
}

/** Run one command as the staff actor. Returns the lines to print. Errors from the data-access layer propagate. */
export async function runCliCommand(db: Database, cmd: CliCommand, now: number = Date.now()): Promise<string[]> {
  const roster = await checkStaffHandle(db, cmd.staff);
  const lines = await runChecked(db, cmd, now);
  return roster === "no_roster" ? [...lines, noRosterWarning] : lines;
}

async function runChecked(db: Database, cmd: CliCommand, now: number): Promise<string[]> {
  const ctx = { db, actor: staffActor(cmd) };
  switch (cmd.command) {
    case "list": {
      const holds = await listActiveLegalHolds(ctx);
      return holds.length === 0 ? ["No active holds."] : holds.map(holdLine);
    }
    case "show": {
      const h = await getFamilyLegalHolds(ctx, cmd.family);
      return [
        `Family ${h.familyId}: ${h.held ? "ON HOLD, deletions paused" : "not on hold"}`,
        ...h.active.map((a) => `  active: ${holdLine(a)}`),
        ...h.history.map(
          (e) =>
            `  ${e.occurredAt.toISOString()}  ${e.kind}  ${e.reasonCode}  by ${e.actorId}  expires ${day(e.expiresAt)}` +
            (e.previousExpiresAt ? `  (was ${day(e.previousExpiresAt)})` : "") +
            (e.clearReason ? `  (${e.clearReason})` : ""),
        ),
      ];
    }
    case "set": {
      const terms = legalHoldTerms[cmd.reason];
      if (!cmd.apply) {
        const current = await getFamilyLegalHolds(ctx, cmd.family);
        const expiry = cmd.expires ?? new Date(now + terms.defaultDays * 86_400_000);
        const existing = current.active.find((a) => a.reasonCode === cmd.reason);
        return [
          `Dry run (${cmd.env}): would ${existing ? "extend" : "set"} a ${cmd.reason} hold on ${cmd.family}, expiring ${day(expiry)}${existing ? ` (now ${day(existing.expiresAt)})` : ""}.`,
          `Basis: ${terms.basis}`,
          "Run again with --apply to make the change.",
        ];
      }
      const change = await setLegalHold(ctx, { familyId: cmd.family, reasonCode: cmd.reason, ...(cmd.expires ? { expiresAt: cmd.expires } : {}) }, now);
      return [`${change.kind === "set" ? "Set" : "Extended"} (${cmd.env}): ${holdLine(change.hold)}`, `Audit event ${change.event.id}.`];
    }
    case "clear": {
      if (!cmd.apply) {
        const current = await getFamilyLegalHolds(ctx, cmd.family);
        const existing = current.active.find((a) => a.reasonCode === cmd.reason);
        if (!existing) return [`Dry run (${cmd.env}): ${cmd.family} has no active ${cmd.reason} hold; nothing to clear.`];
        const others = current.active.filter((a) => a.reasonCode !== cmd.reason).length;
        return [
          `Dry run (${cmd.env}): would clear the ${cmd.reason} hold on ${cmd.family} (${cmd.clearReason}); ${others > 0 ? `${others} other hold(s) keep the family on hold` : "deletions resume at the next nightly sweep"}.`,
          "Run again with --apply to make the change.",
        ];
      }
      const change = await clearLegalHold(ctx, { familyId: cmd.family, reasonCode: cmd.reason, clearReason: cmd.clearReason }, now);
      return [
        `Cleared (${cmd.env}): ${holdLine(change.hold)} (${cmd.clearReason})`,
        change.event.familyHeldAfter ? "The family is still on hold under another code." : "Deletions resume at the next nightly sweep.",
        `Audit event ${change.event.id}.`,
      ];
    }
  }
}
