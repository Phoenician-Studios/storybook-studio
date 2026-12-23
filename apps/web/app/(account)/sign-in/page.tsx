import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountShell, Unavailable } from "@/components/account/AccountShell";
import { SignInForm } from "@/components/account/SignInForm";
import { googleErrorFor } from "@/components/account/authApi";
import { currentKidMode, currentParent, googleSignInEnabled, turnstileSiteKey } from "@/lib/auth";

export const metadata: Metadata = { title: "Sign in" };

// Per request: it depends on the session cookie.
export const dynamic = "force-dynamic";

// Parent sign-in (SS-60). Children never sign in here: they use their
// picture password or PIN under a parent's session (SS-64, /kids). A device
// in kid mode goes back there: the grown-up signs out first ("I'm a grown-up").
export default async function SignInPage({ searchParams }: { readonly searchParams: Promise<{ error?: string | string[] }> }) {
  if (await currentParent()) redirect("/family");
  if ((await currentKidMode()).state === "kid_mode") redirect("/kids");
  const [siteKey, google, { error }] = await Promise.all([turnstileSiteKey(), googleSignInEnabled(), searchParams]);
  const initialError = error === undefined ? null : googleErrorFor(String(error));
  return (
    <AccountShell>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[34px] font-semibold">Welcome back</h1>
          <p className="text-[17px] text-ink-muted">Sign in with your parent account.</p>
        </div>
        {siteKey ? <SignInForm siteKey={siteKey} google={google} initialError={initialError} /> : <Unavailable />}
      </div>
    </AccountShell>
  );
}
