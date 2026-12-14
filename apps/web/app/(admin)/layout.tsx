import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { currentStaff } from "@/lib/staff/session";

export const metadata: Metadata = {
  title: "Staff review",
  robots: { index: false, follow: false },
};

// Per request: it depends on the staff session.
export const dynamic = "force-dynamic";

// Route group for the staff admin surface (SS-110): the moderation and
// print-QA review queue. Only a verified staff session gets in (currentStaff,
// SS-171), checked on the server; everyone else, parents and kid mode
// included, gets a plain 404, so the surface doesn't announce itself. Until
// staff sign-in lands (SS-171) currentStaff is always null and so is this
// whole group. On staging it is also behind the Cloudflare Access
// application that covers the host. Each page still goes through the policy
// layer for everything it loads. Staff-only: no child-facing screen here, and
// no third-party scripts.
export default async function AdminLayout({ children }: { children: ReactNode }) {
  if ((await currentStaff()) === null) notFound();
  return (
    <div data-route-group="admin" className="min-h-screen bg-paper text-ink">
      {children}
    </div>
  );
}
