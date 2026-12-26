import type { Metadata } from "next";
import type { ReactNode } from "react";
import { KidBackBar } from "@/components/kids/KidBackBar";
import { EditorBackBar } from "@/components/parent/EditorBackBar";
import { MaybeStaffViewBanner } from "@/components/staffView/StaffViewBanner";
import { Toaster } from "@/components/toast/Toaster";
import { currentChild, currentParent } from "@/lib/auth";
import { currentStaffView } from "@/lib/staffView/session";
// Self-hosted fonts from npm (served from our own origin, no third-party request).
import "@fontsource/fredoka/500.css";
import "@fontsource/fredoka/600.css";
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Route group for the book editor (kid and parent modes). Child-facing: no
// third-party scripts, SDKs or trackers may be added here.
// A parent gets a bar back to the bookshelf (SS-216); a child gets one to their
// own home (SS-217), never to the parent area.
// The god view's banner (SS-190) while a staff member views these screens.
export default async function EditorLayout({ children }: { children: ReactNode }) {
  // The child first, as the book pages do.
  const child = await currentChild();
  return (
    <div data-route-group="editor">
      <MaybeStaffViewBanner view={await currentStaffView()} />
      {child ? <KidBackBar /> : (await currentParent()) ? <EditorBackBar /> : null}
      {children}
      <Toaster hearIt />
    </div>
  );
}
