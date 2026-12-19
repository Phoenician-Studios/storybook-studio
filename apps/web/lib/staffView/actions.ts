"use server";

import { AccessDeniedError, endStaffView, findStaffViewTarget, InvalidInputError, recordStaffViewPage, startStaffView } from "@storybook-studio/db/access";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { getBindings } from "@/lib/bindings";
import { errorName, serverLog } from "@/lib/log";
import { currentStaff, getStaffAuth } from "@/lib/staff/session";
import { staffViewCookieName, staffViewCookieOptions, staffViewToken } from "./session";

// Server actions for the god view (SS-190). Looking a parent up and starting
// a view need the verified staff session (posted from /admin/view-as, where
// the staff cookie goes); the staff actor comes from it, never from the
// form. Exit and the page trail work from the view cookie alone, because
// they run on parent and kid pages, where the staff cookie is never sent.
// Nothing here logs an email, a reason or a token.

const lookupForm = z.strictObject({ email: z.string().min(3).max(320) });
const startForm = z.strictObject({
  parentUserId: z.string().min(1).max(64),
  /** "parent", or a child profile ID of the same family. */
  viewAs: z.string().min(1).max(64),
  reason: z.string().max(2000),
});

/** Find a parent by the email the staff member typed, then show them on the page by ID (the email stays out of the URL). */
export async function findStaffViewTargetAction(formData: FormData): Promise<void> {
  const staff = await currentStaff();
  if (staff === null) notFound();
  const form = lookupForm.safeParse({ email: formData.get("email") ?? undefined });
  if (!form.success) redirect("/admin/view-as?error=invalid");
  let parentUserId: string | null = null;
  try {
    const { db } = await getBindings();
    parentUserId = (await findStaffViewTarget({ db, actor: staff }, { email: form.data.email })).parentUserId;
  } catch (error) {
    if (!(error instanceof AccessDeniedError) && !(error instanceof InvalidInputError)) {
      serverLog.log("error", "staff_view.lookup_failed", { error: errorName(error) });
    }
  }
  redirect(parentUserId === null ? "/admin/view-as?error=not_found" : `/admin/view-as?parent=${encodeURIComponent(parentUserId)}`);
}

/** Start a view: sets the view cookie and opens the parent's family page or the child's kid home. */
export async function startStaffViewAction(formData: FormData): Promise<void> {
  if ((await currentStaff()) === null) notFound();
  const form = startForm.safeParse({
    parentUserId: formData.get("parentUserId") ?? undefined,
    viewAs: formData.get("viewAs") ?? undefined,
    reason: formData.get("reason") ?? undefined,
  });
  if (!form.success) redirect("/admin/view-as?error=invalid");
  const { parentUserId, viewAs, reason } = form.data;
  const back = `/admin/view-as?parent=${encodeURIComponent(parentUserId)}`;
  let token: string | null = null;
  let refusal = "failed";
  try {
    const { auth, db } = await getStaffAuth();
    ({ token } = await startStaffView(auth, db, await headers(), { parentUserId, childProfileId: viewAs === "parent" ? null : viewAs, reason }));
  } catch (error) {
    if (error instanceof InvalidInputError) refusal = error.field === "reason" ? "reason" : "invalid";
    else if (error instanceof AccessDeniedError) refusal = "not_found";
    else serverLog.log("error", "staff_view.start_failed", { error: errorName(error) });
  }
  if (token === null) redirect(`${back}&error=${refusal}`);
  const { appEnv } = await getBindings();
  (await cookies()).set(staffViewCookieName(appEnv), token, staffViewCookieOptions(appEnv));
  redirect(viewAs === "parent" ? "/family" : "/kids/home");
}

/** The banner's Exit: ends the view behind this browser's view cookie and removes the cookie. */
export async function endStaffViewAction(): Promise<void> {
  const token = await staffViewToken();
  if (token !== null) {
    try {
      const { db } = await getBindings();
      await endStaffView(db, token);
    } catch (error) {
      serverLog.log("error", "staff_view.end_failed", { error: errorName(error) });
    }
  }
  const { appEnv } = await getBindings();
  (await cookies()).delete({ name: staffViewCookieName(appEnv), ...staffViewCookieOptions(appEnv) });
  redirect("/admin/view-as?ended=1");
}

/** The page trail: the banner reports each page the view opens (its path only). */
export async function recordStaffViewPageAction(path: string): Promise<void> {
  const token = await staffViewToken();
  if (token === null || typeof path !== "string") return;
  try {
    const { db } = await getBindings();
    await recordStaffViewPage(db, token, path);
  } catch (error) {
    serverLog.log("warn", "staff_view.page_failed", { error: errorName(error) });
  }
}
