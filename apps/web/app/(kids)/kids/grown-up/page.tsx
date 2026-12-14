import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/account/SignOutButton";
import { PinInput } from "@/components/grownUp/PinInput";
import { KidHeader } from "@/components/kids/KidHeader";
import { currentKidMode } from "@/lib/auth";
import { exitKidModeAction } from "@/lib/grownUp/actions";

export const metadata: Metadata = { title: "Grown-ups only" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

const errors: Record<string, string> = {
  wrong_pin: "That isn’t the grown-up PIN.",
  locked: "Too many tries. Wait 15 minutes, or sign out and sign in with your password.",
  no_pin: "No grown-up PIN is set yet. Sign out, then sign in with your password.",
  invalid: "Enter the 4-digit grown-up PIN.",
  failed: "Something went wrong. Please try again.",
};

// "I'm a grown-up" on a device in kid mode (SS-65, replacing SS-64's sign-out
// stopgap): the grown-up enters their PIN to leave kid mode and get back to
// their settings. The server checks the PIN against the parent of the
// session this device holds, with the rate limit and lockout. Signing out
// always works too, and then needs the account password.
export default async function KidsGrownUpPage({ searchParams }: { readonly searchParams: Promise<{ error?: string }> }) {
  const session = await currentKidMode();
  if (session.state === "signed_out") redirect("/kids");
  if (session.state === "parent") redirect("/family");
  const { error } = await searchParams;
  const message = error ? (errors[error] ?? errors.failed) : null;

  return (
    <>
      <KidHeader />
      <main className="mx-auto flex max-w-xl flex-col items-start gap-5 px-4 py-8">
        <h1 className="font-story text-[32px] font-semibold">Grown-ups only</h1>
        <p className="text-lg leading-relaxed">Enter your grown-up PIN to leave kid mode on this device.</p>
        <form action={exitKidModeAction} className="flex flex-col gap-4">
          <PinInput id="exit-pin" label="Grown-up PIN" size="kid" />
          <p role="alert" aria-live="assertive" className="text-lg font-bold text-error empty:hidden">
            {message ?? ""}
          </p>
          <button type="submit" className={`min-h-14 self-start rounded-2xl bg-teal px-5 text-lg font-bold text-white ${focus}`}>
            Unlock
          </button>
        </form>
        <Link href={session.child ? "/kids/home" : "/kids"} className={`inline-flex min-h-12 items-center font-bold text-teal ${focus}`}>
          Back
        </Link>
        <div className="flex flex-col gap-1">
          <p className="text-sm text-ink-muted">Forgot your PIN? Sign out, sign in with your password, then set a new PIN.</p>
          <SignOutButton label="Sign out" />
        </div>
      </main>
    </>
  );
}
