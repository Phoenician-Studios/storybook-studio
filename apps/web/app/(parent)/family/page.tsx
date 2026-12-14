import { getConsentStatus, getGrownUpPinStatus } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/account/SignOutButton";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { startKidModeAction } from "@/lib/kids/actions";

export const metadata: Metadata = { title: "Family" };

// Per request: it depends on the session and the family's consent.
export const dynamic = "force-dynamic";

// Placeholder for the family bookshelf (a later ticket). The (parent) layout
// lets only a signed-in, verified parent reach it (SS-60). Until the family
// has verifiable parental consent (SS-61), it points the parent to the notice
// and consent step; the server refuses child data either way.
export default async function FamilyPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ consent?: string; locked?: string }>;
}) {
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [status, pin] = await Promise.all([getConsentStatus(ctx, parent.familyId), getGrownUpPinStatus(ctx, parent.familyId)]);
  const { consent, locked } = await searchParams;

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 p-8 text-ink">
      <h1 className="text-2xl font-semibold">Family</h1>
      {locked ? (
        <p role="status" className="rounded-2xl border border-line bg-white p-4 font-bold">
          Grown-up choices are locked on this device.
        </p>
      ) : null}
      {!pin.isSet ? (
        // Set-up step 2 (SS-65), and the path for parents who signed up before the grown-up PIN existed.
        <section aria-labelledby="pin-h" className="flex flex-col gap-2 rounded-2xl border-2 border-teal bg-white p-5">
          <h2 id="pin-h" className="text-lg font-semibold">
            Next: set your grown-up PIN
          </h2>
          <p className="leading-relaxed text-ink-muted">
            A 4-digit PIN, separate from your password. You’ll need it to give or change consent, change AI levels,
            approve books and leave kid mode.
          </p>
          <Link href="/settings/grown-up-pin" className="self-start font-bold text-teal">
            Set your grown-up PIN
          </Link>
        </section>
      ) : null}
      {status.vpc ? (
        <>
          {consent === "recorded" ? (
            <p role="status" className="rounded-2xl border border-line bg-white p-4 font-bold">
              Thank you. Your consent is recorded.
            </p>
          ) : null}
          <p className="text-sm text-ink-muted">You’re signed in. The family bookshelf comes with a later ticket.</p>
          <Link href="/family/children" className="self-start font-bold text-teal">
            Your children and their AI help
          </Link>
          <section aria-labelledby="kid-mode-h" className="flex flex-col gap-2 rounded-2xl border border-line bg-white p-5">
            <h2 id="kid-mode-h" className="text-lg font-semibold">
              Hand this device to your child
            </h2>
            <p className="leading-relaxed text-ink-muted">
              Your child signs in with their avatar and PIN or secret pictures. Your settings, orders and sharing stay locked
              on this device until you enter your grown-up PIN.
            </p>
            {pin.isSet ? (
              <form action={startKidModeAction}>
                <button
                  type="submit"
                  className="min-h-12 rounded-2xl bg-teal px-5 font-bold text-white focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-marigold"
                >
                  Start kid mode
                </button>
              </form>
            ) : (
              // You leave kid mode with the grown-up PIN (SS-65), so set one first.
              <p className="font-bold">Set your grown-up PIN first, so you can get back to your settings.</p>
            )}
          </section>
        </>
      ) : pin.isSet ? (
        <section aria-labelledby="consent-h" className="flex flex-col gap-2 rounded-2xl border-2 border-teal bg-white p-5">
          <h2 id="consent-h" className="text-lg font-semibold">
            Next: verify you’re a parent
          </h2>
          <p className="leading-relaxed text-ink-muted">
            Before your child can use Storybook Studio, read our notice to parents and give your consent.
          </p>
          <Link href="/consent" className="self-start font-bold text-teal">
            Read the notice
          </Link>
        </section>
      ) : null}
      <Link href="/settings/consent" className="self-start font-bold text-teal">
        Your consent record
      </Link>
      <Link href="/settings/privacy" className="self-start font-bold text-teal">
        Your children’s data
      </Link>
      {pin.isSet ? (
        <Link href="/settings/grown-up-pin" className="self-start font-bold text-teal">
          Your grown-up PIN
        </Link>
      ) : null}
      <div>
        <SignOutButton />
      </div>
    </main>
  );
}
