import type { Metadata } from "next";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
// The serif of the headings (SS-220), self-hosted: served from our own origin,
// no font service. Newsreader, SIL OFL 1.1 (public/licenses/newsreader-OFL.txt).
import "@fontsource-variable/newsreader/wght.css";
import { SessionKeepAlive } from "@/components/account/SessionKeepAlive";
import { BookNav } from "@/components/navigation/BookNav";
import { ParentHeader } from "@/components/parent/ParentHeader";
import { MaybeStaffViewBanner } from "@/components/staffView/StaffViewBanner";
import { Toaster } from "@/components/toast/Toaster";
import { currentKidMode, currentParent } from "@/lib/auth";
import { currentStaffView } from "@/lib/staffView/session";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Per request: it depends on the session cookie.
export const dynamic = "force-dynamic";

// Route group for the parent (account owner) area. Only a signed-in parent
// with a verified email gets in (SS-60), checked on the server. A device in
// kid mode (SS-64) has no parent actor and goes back to kid sign-in. Pages
// inside still go through the policy layer for every family resource they load.
// A staff member's god view (SS-190) shows the viewed parent, view-only, under
// its banner; it has no parent session to keep alive.
export default async function ParentLayout({ children }: { children: ReactNode }) {
  if (!(await currentParent())) {
    const session = await currentKidMode();
    redirect(session.state === "kid_mode" ? "/kids" : "/sign-in");
  }
  const view = await currentStaffView();
  return (
    <div data-route-group="parent">
      <MaybeStaffViewBanner view={view} />
      {view === null ? <SessionKeepAlive /> : null}
      <ParentHeader />
      <BookNav viewer="parent" />
      {children}
      <Toaster />
    </div>
  );
}
