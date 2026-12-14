import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkOperator, enrollmentUrl, parseStaffCliArgs, runStaffCliCommand, StaffCliUsageError } from "../scripts/staff-account/cli";
import type { Database } from "../src/access";
import { staffAuthEvent, staffUser } from "../src/schema";
import { localD1 } from "./access/d1";

// The staff-account operator CLI (SS-171): argument validation (zod), dry
// run by default, --confirm-env on production, the operator check, and each
// command against a local D1. Synthetic data only.

const base = ["--env", "local", "--operator", "ops-first"];

describe("parseStaffCliArgs", () => {
  it("parses each command, dry run unless --apply", () => {
    expect(parseStaffCliArgs(["list", ...base])).toEqual({ command: "list", env: "local", operator: "ops-first" });
    expect(parseStaffCliArgs(["create", ...base, "--handle", "ops-two", "--email", "ops-two@example.test"])).toMatchObject({ command: "create", apply: false });
    expect(parseStaffCliArgs(["disable", ...base, "--handle", "ops-two", "--apply"])).toMatchObject({ command: "disable", apply: true });
  });

  it("refuses names and emails as handles, stray options, unknown commands and missing operators", () => {
    for (const args of [
      ["create", ...base, "--handle", "Jane Doe", "--email", "x@example.test"],
      ["create", ...base, "--handle", "jane@example.test", "--email", "x@example.test"],
      ["create", ...base, "--handle", "ops-two", "--email", "not-an-email"],
      ["list", ...base, "--handle", "ops-two"],
      ["delete", ...base],
      ["list", "--env", "local"],
      ["list", "--env", "prod", "--operator", "ops-first"],
    ]) {
      expect(() => parseStaffCliArgs(args), args.join(" ")).toThrow(StaffCliUsageError);
    }
  });

  it("needs --confirm-env production to change production", () => {
    const prod = ["--env", "production", "--operator", "ops-first", "--handle", "ops-two", "--apply"];
    expect(() => parseStaffCliArgs(["disable", ...prod])).toThrow(/confirm-env production/);
    expect(parseStaffCliArgs(["disable", ...prod, "--confirm-env", "production"])).toMatchObject({ confirmEnv: "production" });
    // A dry run on production needs no confirmation.
    expect(parseStaffCliArgs(["disable", "--env", "production", "--operator", "ops-first", "--handle", "ops-two"])).toMatchObject({ apply: false });
  });

  it("builds the enrollment link from APP_URL, token in the fragment", () => {
    const link = { handle: "ops-two", token: "t".repeat(43), expiresAt: new Date() };
    expect(enrollmentUrl("https://staging.example.test/anything", link)).toBe(`https://staging.example.test/admin/enroll#${"t".repeat(43)}`);
    expect(enrollmentUrl(undefined, link)).toBe(`<APP_URL>/admin/enroll#${"t".repeat(43)}`);
  });
});

describe("runStaffCliCommand", () => {
  let db: Database;
  let dispose: () => Promise<void>;
  beforeEach(async () => {
    ({ db, dispose } = await localD1());
  }, 60_000);
  afterEach(async () => {
    await dispose();
  });

  const run = (args: string[]) => runStaffCliCommand(db, parseStaffCliArgs(args), "http://localhost:3000");

  it("a dry run changes nothing", async () => {
    const out = await run(["create", ...base, "--handle", "ops-first", "--email", "ops-first@example.test"]);
    expect(out.join("\n")).toMatch(/Dry run/);
    expect(await db.select().from(staffUser)).toHaveLength(0);
  });

  it("bootstrap: the first account can be created by its own operator; then only active staff operate", async () => {
    const out = await run(["create", ...base, "--handle", "ops-first", "--email", "ops-first@example.test", "--apply"]);
    expect(out.join("\n")).toMatch(/first one/);
    expect(out.join("\n")).toMatch(/http:\/\/localhost:3000\/admin\/enroll#[A-Za-z0-9_-]{43}/);
    // Still no active account (not enrolled): a second create is a bootstrap too, but other changes need an active operator.
    await expect(checkOperator(db, parseStaffCliArgs(["disable", ...base, "--handle", "ops-first"]))).rejects.toBeInstanceOf(StaffCliUsageError);
    await db.update(staffUser).set({ twoFactorEnabled: true }).where(eq(staffUser.handle, "ops-first"));
    await expect(run(["create", "--env", "local", "--operator", "made-up", "--handle", "ops-two", "--email", "ops-two@example.test", "--apply"])).rejects.toBeInstanceOf(
      StaffCliUsageError,
    );
    await run(["create", ...base, "--handle", "ops-two", "--email", "ops-two@example.test", "--apply"]);
    expect((await run(["list", ...base])).join("\n")).toMatch(/ops-two {2}admin {2}enrollment_pending/);
    await run(["reset-enrollment", ...base, "--handle", "ops-two", "--apply"]);
    await run(["disable", ...base, "--handle", "ops-two", "--apply"]);
    await run(["remove", ...base, "--handle", "ops-two", "--apply"]);
    const trail = await db.select().from(staffAuthEvent).where(eq(staffAuthEvent.staffHandle, "ops-two"));
    expect(trail.map((e) => e.kind)).toEqual(["account_created", "enrollment_reissued", "disabled", "removed"]);
    expect(trail.every((e) => e.byHandle === "ops-first")).toBe(true);
  });

  it("never prints an email, password, secret or recovery code", async () => {
    const out = await run(["create", ...base, "--handle", "ops-first", "--email", "ops-first@example.test", "--apply"]);
    expect(out.join("\n")).not.toContain("@example.test");
    await db.update(staffUser).set({ twoFactorEnabled: true }).where(eq(staffUser.handle, "ops-first"));
    expect((await run(["list", ...base])).join("\n")).not.toContain("@example.test");
  });
});
