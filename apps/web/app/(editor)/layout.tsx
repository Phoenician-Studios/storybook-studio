import type { Metadata } from "next";
import type { ReactNode } from "react";
import { EditorBackBar } from "@/components/parent/EditorBackBar";
import { MaybeStaffViewBanner } from "@/components/staffView/StaffViewBanner";
import { currentParent } from "@/lib/auth";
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
// A parent gets a bar back to the bookshelf (SS-216); a child never does.
// The god view's banner (SS-190) while a staff member views these screens.
export default async function EditorLayout({ children }: { children: ReactNode }) {
  return (
    <div data-route-group="editor">
      <MaybeStaffViewBanner view={await currentStaffView()} />
      {(await currentParent()) ? <EditorBackBar /> : null}
      {children}
    </div>
  );
}
