import { AccessDeniedError, findStaffViewTarget, InvalidInputError, type StaffViewTarget } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getBindings } from "@/lib/bindings";
import { currentStaff } from "@/lib/staff/session";
import { endStaffViewAction, findStaffViewTargetAction, startStaffViewAction } from "@/lib/staffView/actions";
import { currentStaffView } from "@/lib/staffView/session";

export const metadata: Metadata = { title: "View as a family" };

// Per request: it depends on the staff session.
export const dynamic = "force-dynamic";

const buttonClass = "min-h-control rounded-control border-card border-ink bg-white px-4 font-strong";

const errors: Readonly<Record<string, string>> = {
  not_found: "No parent account matches that email.",
  invalid: "That didn't work. Check what you entered and try again.",
  reason: "Give a reason of at least 10 characters.",
  failed: "The view couldn't start. Try again.",
};

// The god view (SS-190): a staff member looks a parent up by email and views
// the app as that parent, or as one of the family's children, view-only.
// Starting needs a reason; the start, the end and each page viewed go in the
// staff view trail, which the family never sees. The layout already lets in
// only a verified staff session; the lookup and the start check the policy
// (`staffView.start`) again.
export default async function ViewAsPage({ searchParams }: { searchParams: Promise<{ parent?: string; error?: string; ended?: string }> }) {
  const staff = await currentStaff();
  if (staff === null) notFound();
  const { parent, error, ended } = await searchParams;
  const active = await currentStaffView();

  let target: StaffViewTarget | null = null;
  let lookupError = error;
  if (typeof parent === "string" && parent.length > 0) {
    try {
      const { db } = await getBindings();
      target = await findStaffViewTarget({ db, actor: staff }, { parentUserId: parent });
    } catch (e) {
      if (!(e instanceof AccessDeniedError) && !(e instanceof InvalidInputError)) throw e;
      lookupError = "not_found";
    }
  }

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 p-8">
      <h1 className="text-2xl font-semibold">View the app as a family</h1>
      <p>
        You see the app as the parent, or as one of their children, exactly as they would, but <strong>view only</strong>: nothing can be saved,
        sent, approved, bought or downloaded. Who you viewed, why, when and which pages are recorded. The family isn&apos;t told.
      </p>

      {ended === "1" ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Staff view ended.
        </p>
      ) : null}
      {active !== null ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-card border-card border-ink bg-[#ffd400] p-4">
          <p className="font-strong">A staff view is open in this browser. Starting another ends it.</p>
          <form action={endStaffViewAction}>
            <button type="submit" className={buttonClass}>
              Exit staff view
            </button>
          </form>
        </div>
      ) : null}
      {lookupError !== undefined ? (
        <p role="alert" className="rounded-card border border-error bg-white p-4 font-strong text-error">
          {errors[lookupError] ?? errors.failed}
        </p>
      ) : null}

      <form action={findStaffViewTargetAction} className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 font-strong">
          Parent&apos;s email
          <input name="email" type="email" required autoComplete="off" className="min-h-control rounded-field border-card border-field px-3 font-normal" />
        </label>
        <button type="submit" className={buttonClass}>
          Find
        </button>
      </form>

      {target !== null ? (
        <section aria-labelledby="target-h" className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
          <h2 id="target-h" className="text-xl font-semibold">
            Parent account found
          </h2>
          {!target.emailVerified ? (
            <p>This parent hasn&apos;t verified their email yet, so there is nothing to view: they only see the sign-in page.</p>
          ) : (
            <form action={startStaffViewAction} className="flex flex-col gap-4">
              <input type="hidden" name="parentUserId" value={target.parentUserId} />
              <fieldset className="flex flex-col gap-2">
                <legend className="font-strong">View as</legend>
                <label className="flex min-h-control items-center gap-2">
                  <input type="radio" name="viewAs" value="parent" defaultChecked required /> The parent
                </label>
                {target.children.map((c) => (
                  <label key={c.childProfileId} className="flex min-h-control items-center gap-2">
                    <input type="radio" name="viewAs" value={c.childProfileId} disabled={!target.hasVpc} /> {c.nickname} ({c.ageBand}): kid screens
                  </label>
                ))}
                {target.children.length > 0 && !target.hasVpc ? (
                  <p className="text-sm">No parental consent on record, so the children&apos;s kid screens can&apos;t be viewed.</p>
                ) : null}
              </fieldset>
              <label className="flex flex-col gap-1 font-strong">
                Reason
                <span className="text-sm font-normal">Why you need to see this, for example a support ticket number. 10 to 500 characters. No details about a child.</span>
                <textarea name="reason" required minLength={10} maxLength={500} rows={3} className="rounded-field border-card border-field p-3 font-normal" />
              </label>
              <button type="submit" className={buttonClass}>
                Start view-only staff view
              </button>
            </form>
          )}
        </section>
      ) : null}
    </main>
  );
}
