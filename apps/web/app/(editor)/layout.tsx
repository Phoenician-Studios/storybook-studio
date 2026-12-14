import type { Metadata } from "next";
import type { ReactNode } from "react";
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
export default function EditorLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="editor">{children}</div>;
}
