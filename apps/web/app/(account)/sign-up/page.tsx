import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountShell, Unavailable } from "@/components/account/AccountShell";
import { SetupSteps } from "@/components/account/SetupSteps";
import { SignUpForm } from "@/components/account/SignUpForm";
import { currentParent, googleSignInEnabled, turnstileSiteKey } from "@/lib/auth";

export const metadata: Metadata = { title: "Set up your family" };

// Per request: it depends on the session cookie.
export const dynamic = "force-dynamic";

// Parent sign-up (SS-60): step 1 of family set-up. A parent who is already
// signed in goes to their family; nobody else's family is ever shown here.
export default async function SignUpPage() {
  if (await currentParent()) redirect("/family");
  const [siteKey, google] = await Promise.all([turnstileSiteKey(), googleSignInEnabled()]);
  return (
    <AccountShell>
      <SetupSteps current={1} />
      <div className="flex min-w-0 flex-[999_1_480px] flex-col gap-5">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-[34px] font-semibold">Set up your family</h1>
          <p className="text-[17px] text-ink-muted">Start with your own account. Your child’s space comes later, after your consent.</p>
        </div>
        {siteKey ? <SignUpForm siteKey={siteKey} google={google} /> : <Unavailable />}
      </div>
    </AccountShell>
  );
}
