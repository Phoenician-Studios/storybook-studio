import { can } from "@storybook-studio/policy";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { AccountShell } from "@/components/account/AccountShell";
import { StaffSignOutButton } from "@/components/staff/StaffSignOutButton";
import { currentStaffSession } from "@/lib/staff/session";
import { Card } from "@/components/ui/Card";

export const metadata: Metadata = { title: "Staff account" };

// Per request: it depends on the staff session cookie.
export const dynamic = "force-dynamic";

// The signed-in staff member's account (SS-171): who you are signed in as,
// when the session ends, and sign-out. No staff session (a parent, a child,
// anyone signed out) goes to staff sign-in; the policy layer decides
// `staffArea.enter` for the actor the session layer built.
export default async function StaffAccountPage() {
  const session = await currentStaffSession();
  if (!session) redirect("/admin/sign-in");
  if (!can(session.actor, "staffArea.enter", { type: "staffQueue" })) notFound();
  return (
    <AccountShell>
      <div className="mx-auto flex w-full max-w-[560px] flex-col gap-5">
        <h1 className="text-[34px] font-semibold">Staff account</h1>
        <Card as="div" padding="md">
          <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
          <dt className="font-strong">Signed in as</dt>
          <dd>{session.handle}</dd>
          <dt className="font-strong">Role</dt>
          <dd>{session.role}</dd>
          <dt className="font-strong">Session ends</dt>
          <dd>
            <time dateTime={session.expiresAt.toISOString()}>{session.expiresAt.toISOString().slice(0, 16).replace("T", " ")} UTC</time>
          </dd>
          </dl>
        </Card>
        <StaffSignOutButton />
      </div>
    </AccountShell>
  );
}
