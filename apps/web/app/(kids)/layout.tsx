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

// Route group for kid sign-in and the kid home (SS-64). Child-facing: no
// third-party scripts, SDKs or trackers may be added here. Each page checks
// the session on the server: these screens exist only under a parent session.
export default function KidsLayout({ children }: { children: ReactNode }) {
  return (
    <div data-route-group="kids" className="min-h-screen bg-paper-kid font-body text-ink">
      {children}
    </div>
  );
}
