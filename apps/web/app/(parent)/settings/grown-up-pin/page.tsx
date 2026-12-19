import { getGrownUpPinStatus } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Field, PrimaryButton } from "@/components/account/fields";
import { PinInput } from "@/components/grownUp/PinInput";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { lockGrownUpAction, setGrownUpPinAction } from "@/lib/grownUp/actions";
import { safeNext } from "@/lib/grownUp/paths";

export const metadata: Metadata = { title: "Grown-up PIN" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const errors: Record<string, string> = {
  wrong_password: "That password isn’t right. Your PIN wasn’t changed.",
  rate_limited: "Too many tries. Please wait 15 minutes and try again.",
  weak_pin: "That PIN is too easy to guess. Avoid repeated digits and runs like 1234.",
  matches_child_pin: "That’s one of your children’s PINs. Pick a different one.",
  mismatch: "The two PINs don’t match.",
  invalid: "Enter your password and a 4-digit PIN.",
  failed: "We couldn’t save your PIN. Please try again.",
};

// The grown-up PIN (SS-65), "Grown-up PIN" on the Settings mockup board: set
// it (step 2 of family set-up, and the path for parents who signed up before
// it existed) or change it. Both need the account password, never the old
// PIN, so a forgotten PIN can be replaced. Checked on the server.
export default async function GrownUpPinPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ error?: string; saved?: string; next?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const status = await getGrownUpPinStatus({ db, actor: parent }, parent.familyId);
  const { error, saved, next: rawNext } = await searchParams;
  const next = safeNext(rawNext, status.isSet ? "/settings/grown-up-pin" : "/family");
  const message = error ? (errors[error] ?? errors.failed) : null;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-6 px-4 py-8 text-ink sm:px-8">
      <div className="flex flex-col gap-1.5">
        <Link href="/family" className="self-start font-strong text-teal">
          Back to your family
        </Link>
        <h1 className="text-[32px] font-semibold">{status.isSet ? "Change your grown-up PIN" : "Set your grown-up PIN"}</h1>
      </div>

      {saved ? (
        <p role="status" className="rounded-card border border-line bg-white p-4 font-strong">
          Your grown-up PIN is saved.
        </p>
      ) : null}

      <section aria-labelledby="pin-h" className="flex flex-col gap-4 rounded-card border border-line bg-white p-6">
        <div className="flex flex-col gap-1.5">
          <h2 id="pin-h" className="text-[22px] font-semibold">
            Grown-up PIN
          </h2>
          <p className="leading-relaxed text-ink-muted">
            A 4-digit PIN, separate from your account password. You’ll enter it to give or change consent, change AI
            levels, approve a book for print or sharing, or leave kid mode on a child’s tablet. Don’t share it with the
            children, and don’t reuse one of their PINs.
          </p>
        </div>
        <form action={setGrownUpPinAction} className="flex flex-col gap-4">
          <input type="hidden" name="next" value={next} />
          <Field
            id="pin-password"
            label="Your account password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            maxLength={128}
            hint={status.isSet ? "Needed to change your PIN. You don’t need the old PIN." : "To check it’s you."}
          />
          <div className="flex flex-wrap gap-4">
            <PinInput id="pin-new" label={status.isSet ? "New PIN" : "PIN"} />
            <PinInput id="pin-confirm" name="pinConfirm" label="Type it again" />
          </div>
          <p role="alert" aria-live="assertive" className="min-h-6 font-strong text-error">
            {message ?? ""}
          </p>
          <div>
            <PrimaryButton>Save PIN</PrimaryButton>
          </div>
        </form>
      </section>

      {status.unlocked ? (
        <section aria-labelledby="lock-h" className="flex flex-col gap-2 rounded-card border border-line bg-white p-6">
          <h2 id="lock-h" className="text-lg font-semibold">
            Unlocked on this device
          </h2>
          <p className="leading-relaxed text-ink-muted">Grown-up choices stay unlocked here for up to 10 minutes after you enter your PIN.</p>
          <form action={lockGrownUpAction}>
            <button
              type="submit"
              className="min-h-control rounded-control border-card border-ink bg-white px-4 font-strong text-ink focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus"
            >
              Lock now
            </button>
          </form>
        </section>
      ) : null}
    </main>
  );
}
