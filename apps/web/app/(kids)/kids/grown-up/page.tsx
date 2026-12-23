import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/account/SignOutButton";
import { childReachableClass, GrownUpScreen } from "@/components/grownUp/GrownUpScreen";
import { PinInput } from "@/components/grownUp/PinInput";
import { Button } from "@/components/ui/Button";
import { currentKidMode } from "@/lib/auth";
import { exitKidModeAction } from "@/lib/grownUp/actions";

export const metadata: Metadata = { title: "Grown-ups only" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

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
// always works too, and then needs the account password. A parent who signs
// in with Google and has a PIN lands here to enter it (SS-213).
export default async function KidsGrownUpPage({ searchParams }: { readonly searchParams: Promise<{ error?: string; from?: string }> }) {
  const session = await currentKidMode();
  if (session.state === "signed_out") redirect("/kids");
  if (session.state === "parent") redirect("/family");
  const { error, from } = await searchParams;
  const message = error ? (errors[error] ?? errors.failed) : null;

  // Parent-facing, so the grown-up look inside the kid layout (SS-187). Back
  // stays a 48 px target: a child who tapped "I'm a grown-up" needs it.
  return (
    <GrownUpScreen>
      <h1 className="text-[32px] font-semibold">Grown-ups only</h1>
      <p className="leading-relaxed">
        {from === "google" ? "Enter your grown-up PIN to finish signing in." : "Enter your grown-up PIN to leave kid mode on this device."}
      </p>
      <form action={exitKidModeAction} className="flex flex-col gap-4">
        <PinInput id="exit-pin" label="Grown-up PIN" />
        <p role="alert" aria-live="assertive" className="font-strong text-error empty:hidden">
          {message ?? ""}
        </p>
        <Button type="submit" className="self-start">
          Unlock
        </Button>
      </form>
      <Link href={session.child ? "/kids/home" : "/kids"} className={childReachableClass}>
        Back
      </Link>
      <div className="flex flex-col gap-1">
        <p className="text-sm text-ink-muted">Forgot your PIN? Sign out, sign in with your password, then set a new PIN.</p>
        <SignOutButton label="Sign out" />
      </div>
    </GrownUpScreen>
  );
}
