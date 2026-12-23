"use server";

import {
  AccessDeniedError,
  exitKidMode,
  InvalidInputError,
  lockGrownUpGate,
  setGrownUpPin,
  unlockGrownUpGate,
} from "@storybook-studio/db/access";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { getParentAuth } from "@/lib/auth";
import { errorName, serverLog } from "@/lib/log";
import { safeNext, withQueryParam, type GatedPath } from "./paths";

// Server actions for the grown-up PIN (SS-65). Every one works from the
// parent session cookie on this request, never from an ID in the form: the
// form carries only the PIN (and the account password when setting it), and
// where to go back to (one of `gatedPaths`). The data-access layer checks the
// session, the policy and the rate limit. Nothing here logs a PIN or a password.

const pin = z.string().regex(/^[0-9]{4}$/);
const setForm = z.strictObject({ password: z.string().min(1).max(128), pin, pinConfirm: z.string() });
const pinForm = z.strictObject({ pin });

const field = (formData: FormData, name: string) => {
  const value = formData.get(name);
  return typeof value === "string" ? value : undefined;
};

function withParam(path: GatedPath, name: string, value: string): string {
  return withQueryParam(path, name, value);
}

type SetOutcome = "saved" | "wrong_password" | "weak_password" | "rate_limited" | "weak_pin" | "matches_child_pin" | "mismatch" | "invalid" | "no_session" | "failed";

async function set(formData: FormData): Promise<SetOutcome> {
  const form = setForm.safeParse({ password: field(formData, "password"), pin: field(formData, "pin"), pinConfirm: field(formData, "pinConfirm") });
  if (!form.success) return "invalid";
  if (form.data.pin !== form.data.pinConfirm) return "mismatch";
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await setGrownUpPin(auth, db, requestHeaders, { password: form.data.password, pin: form.data.pin });
  } catch (error) {
    if (error instanceof InvalidInputError) return "invalid";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "grown_up_pin.set_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "not_found" ? "no_session" : "failed";
    }
    serverLog.log("error", "grown_up_pin.set_failed", { error: errorName(error) });
    return "failed";
  }
}

/** Set or change the grown-up PIN with the account password, then go back to where the parent was. */
export async function setGrownUpPinAction(formData: FormData): Promise<void> {
  const next = safeNext(field(formData, "next"), "/family");
  const outcome = await set(formData);
  if (outcome === "no_session") redirect("/sign-in");
  if (outcome === "saved") redirect(next === "/settings/grown-up-pin" ? withParam(next, "saved", "1") : next);
  redirect(`/settings/grown-up-pin?error=${outcome}&next=${encodeURIComponent(next)}`);
}

type UnlockOutcome = "unlocked" | "wrong_pin" | "locked" | "no_pin" | "invalid" | "no_session" | "failed";

async function unlock(formData: FormData): Promise<UnlockOutcome> {
  const form = pinForm.safeParse({ pin: field(formData, "pin") });
  if (!form.success) return "invalid";
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await unlockGrownUpGate(auth, db, requestHeaders, form.data.pin);
  } catch (error) {
    if (error instanceof InvalidInputError) return "invalid";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "grown_up_gate.unlock_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "not_found" ? "no_session" : "failed";
    }
    serverLog.log("error", "grown_up_gate.unlock_failed", { error: errorName(error) });
    return "failed";
  }
}

/** Open the parent approval gate on this device with the grown-up PIN, then go back to the gated screen. */
export async function unlockGrownUpAction(formData: FormData): Promise<void> {
  const next = safeNext(field(formData, "next"));
  const outcome = await unlock(formData);
  if (outcome === "no_session") redirect("/sign-in");
  if (outcome === "unlocked") redirect(next);
  if (outcome === "no_pin") redirect(`/settings/grown-up-pin?next=${encodeURIComponent(next)}`);
  redirect(withParam(next, "pinError", outcome));
}

/** Close the approval gate on this device now. */
export async function lockGrownUpAction(): Promise<void> {
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    await lockGrownUpGate(auth, db, requestHeaders);
  } catch (error) {
    serverLog.log("warn", "grown_up_gate.lock_failed", { error: errorName(error) });
  }
  redirect("/family?locked=1");
}

type ExitOutcome = "exited" | "wrong_pin" | "locked" | "no_pin" | "invalid" | "no_session" | "failed";

async function exit(formData: FormData): Promise<ExitOutcome> {
  const form = pinForm.safeParse({ pin: field(formData, "pin") });
  if (!form.success) return "invalid";
  const requestHeaders = await headers();
  try {
    const { auth, db } = await getParentAuth();
    return await exitKidMode(auth, db, requestHeaders, form.data.pin);
  } catch (error) {
    if (error instanceof InvalidInputError) return "invalid";
    if (error instanceof AccessDeniedError) {
      serverLog.log("warn", "kid_mode.exit_refused", { error: errorName(error), reason: error.reason });
      return error.reason === "not_found" ? "no_session" : "failed";
    }
    serverLog.log("error", "kid_mode.exit_failed", { error: errorName(error) });
    return "failed";
  }
}

/** Leave kid mode on this device with the grown-up PIN (replaces signing out, SS-64). */
export async function exitKidModeAction(formData: FormData): Promise<void> {
  const outcome = await exit(formData);
  if (outcome === "exited") redirect("/family");
  if (outcome === "no_session") redirect("/kids");
  redirect(`/kids/grown-up?error=${outcome}`);
}
