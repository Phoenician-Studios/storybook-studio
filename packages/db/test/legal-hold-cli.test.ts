import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkStaffHandle, CliUsageError, noRosterWarning, parseCliArgs, runCliCommand, staffActor } from "../scripts/legal-hold/cli";
import { createStaffAccount, disableStaffAccount, type Database } from "../src/access";
import { family, legalHoldEvent, staffUser } from "../src/schema";
import { localD1 } from "./access/d1";

// The staff legal-hold CLI (SS-167): argument validation (zod), and each
// command run as the staff actor against a local D1. Synthetic data only.

const base = ["--env", "local", "--staff", "ops-synthetic"];

describe("parseCliArgs", () => {
  it("parses each command", () => {
    expect(parseCliArgs(["list", ...base])).toEqual({ command: "list", env: "local", staff: "ops-synthetic" });
    expect(parseCliArgs(["show", ...base, "--family", "fam-x"])).toMatchObject({ command: "show", family: "fam-x" });
    expect(parseCliArgs(["set", ...base, "--family", "fam-x", "--reason", "litigation", "--expires", "2031-02-03"])).toMatchObject({
      command: "set",
      reason: "litigation",
      apply: false,
      expires: new Date("2031-02-03T23:59:59.999Z"),
    });
    expect(parseCliArgs(["clear", ...base, "--family", "fam-x", "--reason", "litigation", "--clear-reason", "matter_closed", "--apply"])).toMatchObject({
      command: "clear",
      clearReason: "matter_closed",
      apply: true,
    });
  });

  it("refuses a run with no staff handle (no unauthenticated changes), or one that is an email or name", () => {
    expect(() => parseCliArgs(["list", "--env", "local"])).toThrow(CliUsageError);
    for (const staff of ["someone@example.test", "Some Name", "x", "UPPER"]) {
      expect(() => parseCliArgs(["list", "--env", "local", "--staff", staff]), staff).toThrow(CliUsageError);
    }
  });

  it("refuses unknown commands, environments, codes, clear reasons, dates and stray options", () => {
    const bad = [
      ["delete", ...base],
      ["list", "--env", "prod", "--staff", "ops-synthetic"],
      ["set", ...base, "--family", "fam-x", "--reason", "because"],
      ["set", ...base, "--family", "fam-x", "--reason", "litigation", "--expires", "next year"],
      ["set", ...base, "--family", "fam-x", "--reason", "litigation", "--expires", "2031-02-30"],
      ["clear", ...base, "--family", "fam-x", "--reason", "litigation", "--clear-reason", "expired"],
      ["list", ...base, "--reason", "litigation"],
      ["set", ...base, "--family", "fam-x", "--reason", "litigation", "--note", "free text"],
      ["show", ...base],
      ["show", ...base, "--family", "fam-x", "extra"],
    ];
    for (const argv of bad) expect(() => parseCliArgs(argv), argv.join(" ")).toThrow(CliUsageError);
  });

  it("needs --confirm-env production to change a hold on production", () => {
    const prod = ["set", "--env", "production", "--staff", "ops-synthetic", "--family", "fam-x", "--reason", "litigation"];
    expect(parseCliArgs(prod)).toMatchObject({ apply: false });
    expect(() => parseCliArgs([...prod, "--apply"])).toThrow(/confirm-env production/);
    expect(() => parseCliArgs([...prod, "--apply", "--confirm-env", "staging"])).toThrow(CliUsageError);
    expect(parseCliArgs([...prod, "--apply", "--confirm-env", "production"])).toMatchObject({ apply: true });
  });

  it("acts as a staff actor named by --staff only", () => {
    expect(staffActor(parseCliArgs(["list", ...base]))).toEqual({ kind: "admin", staffId: "ops-synthetic" });
  });
});

describe("runCliCommand", () => {
  let db: Database;
  let dispose: () => Promise<void>;
  const t0 = Date.parse("2030-01-01T00:00:00.000Z");

  beforeEach(async () => {
    ({ db, dispose } = await localD1());
    await db.insert(family).values({ id: "fam-cli" });
  }, 60_000);

  afterEach(async () => {
    await dispose();
  });

  it("a dry run changes nothing; --apply sets the hold with one audit event", async () => {
    const dry = await runCliCommand(db, parseCliArgs(["set", ...base, "--family", "fam-cli", "--reason", "ncmec_report"]), t0);
    expect(dry.join("\n")).toMatch(/Dry run.*would set a ncmec_report hold on fam-cli, expiring 2031-01-01/);
    expect(await db.select().from(legalHoldEvent)).toEqual([]);

    const out = await runCliCommand(db, parseCliArgs(["set", ...base, "--family", "fam-cli", "--reason", "ncmec_report", "--apply"]), t0);
    expect(out[0]).toMatch(/^Set \(local\): fam-cli {2}ncmec_report/);
    const [row] = await db.select({ held: family.legalHold }).from(family).where(eq(family.id, "fam-cli"));
    expect(row?.held).toBe(true);
    expect(await db.select().from(legalHoldEvent)).toHaveLength(1);

    const shown = await runCliCommand(db, parseCliArgs(["show", ...base, "--family", "fam-cli"]), t0);
    expect(shown[0]).toMatch(/ON HOLD/);
    expect((await runCliCommand(db, parseCliArgs(["list", ...base]), t0))[0]).toMatch(/fam-cli/);
  });

  it("clears with a dry run first, and refuses an early NCMEC clear", async () => {
    await runCliCommand(db, parseCliArgs(["set", ...base, "--family", "fam-cli", "--reason", "litigation", "--apply"]), t0);
    const dry = await runCliCommand(db, parseCliArgs(["clear", ...base, "--family", "fam-cli", "--reason", "litigation", "--clear-reason", "matter_closed"]), t0);
    expect(dry[0]).toMatch(/deletions resume at the next nightly sweep/);
    const out = await runCliCommand(db, parseCliArgs(["clear", ...base, "--family", "fam-cli", "--reason", "litigation", "--clear-reason", "matter_closed", "--apply"]), t0);
    expect(out[1]).toMatch(/Deletions resume/);

    await runCliCommand(db, parseCliArgs(["set", ...base, "--family", "fam-cli", "--reason", "ncmec_report", "--apply"]), t0);
    await expect(
      runCliCommand(db, parseCliArgs(["clear", ...base, "--family", "fam-cli", "--reason", "ncmec_report", "--clear-reason", "matter_closed", "--apply"]), t0 + 1),
    ).rejects.toMatchObject({ name: "LegalHoldRefusedError", reason: "too_early" });
  });
});

// SS-171: --staff must name an active staff account once the environment has any.
describe("the --staff check (SS-171)", () => {
  let db: Database;
  let dispose: () => Promise<void>;
  beforeEach(async () => {
    ({ db, dispose } = await localD1());
  }, 60_000);
  afterEach(async () => {
    await dispose();
  });

  it("runs with a warning while the environment has no staff accounts", async () => {
    const out = await runCliCommand(db, parseCliArgs(["list", ...base]));
    expect(out.at(-1)).toBe(noRosterWarning);
  });

  it("refuses an unknown, pending or disabled handle once staff accounts exist, and accepts an active one", async () => {
    const created = await createStaffAccount(db, { handle: "ops-synthetic", email: "ops-synthetic@example.test", operator: "ops-synthetic" });
    // Pending (not enrolled): refused.
    await expect(runCliCommand(db, parseCliArgs(["list", ...base]))).rejects.toBeInstanceOf(CliUsageError);
    await expect(checkStaffHandle(db, "made-up-handle")).rejects.toBeInstanceOf(CliUsageError);
    // Mark it enrolled directly (enrollment itself is tested in staffAuth.authz.test.ts).
    await db.update(staffUser).set({ twoFactorEnabled: true }).where(eq(staffUser.handle, created.handle));
    expect(await checkStaffHandle(db, "ops-synthetic")).toBe("active");
    const out = await runCliCommand(db, parseCliArgs(["list", ...base]));
    expect(out).not.toContain(noRosterWarning);
    await disableStaffAccount(db, { handle: "ops-synthetic", operator: "ops-synthetic" });
    await expect(checkStaffHandle(db, "ops-synthetic")).rejects.toBeInstanceOf(CliUsageError);
  });
});
