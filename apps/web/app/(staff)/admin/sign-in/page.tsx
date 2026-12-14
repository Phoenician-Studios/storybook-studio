import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AccountShell } from "@/components/account/AccountShell";
import { StaffSignInForm } from "@/components/staff/StaffSignInForm";
import { turnstileSiteKey } from "@/lib/auth";
import { currentStaff } from "@/lib/staff/session";

export const metadata: Metadata = { title: "Staff sign-in" };

// Per request: it depends on the staff session cookie.
export const dynamic = "force-dynamic";

// Staff sign-in (SS-171). Password and Turnstile, then TOTP. There is no
// staff sign-up: accounts come from the operator CLI (docs/staff-auth.md).
export default async function StaffSignInPage() {
  if (await currentStaff()) redirect("/admin/account");
  const siteKey = await turnstileSiteKey();
  return (
    <AccountShell>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5">
        <h1 className="text-[34px] font-semibold">Staff</h1>
        {siteKey ? (
          <StaffSignInForm siteKey={siteKey} />
        ) : (
          <p role="status" className="rounded-2xl border border-line bg-white p-5 text-ink-muted">
            Staff sign-in isn’t available right now.
          </p>
        )}
      </div>
    </AccountShell>
  );
}
