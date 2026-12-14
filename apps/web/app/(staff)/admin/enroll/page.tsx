import type { Metadata } from "next";
import { AccountShell } from "@/components/account/AccountShell";
import { StaffEnrollForm } from "@/components/staff/StaffEnrollForm";

export const metadata: Metadata = { title: "Staff set-up", referrer: "no-referrer" };

// Staff enrollment (SS-171): the one-time link from the operator CLI. The
// page itself loads nothing; the form posts the link's token to
// /admin/api/enroll, which checks it.
export default function StaffEnrollPage() {
  return (
    <AccountShell>
      <div className="mx-auto flex w-full max-w-[640px] flex-col gap-5">
        <h1 className="text-[34px] font-semibold">Staff set-up</h1>
        <StaffEnrollForm />
      </div>
    </AccountShell>
  );
}
