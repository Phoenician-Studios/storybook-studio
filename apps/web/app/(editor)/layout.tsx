import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Route group for the book editor (kid and parent modes). Child-facing: no
// third-party scripts, SDKs or trackers may be added here.
export default function EditorLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="editor">{children}</div>;
}
