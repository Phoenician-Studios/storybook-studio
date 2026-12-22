import type { Metadata } from "next";
import type { ReactNode } from "react";
// Self-hosted fonts from npm (served from our own origin, no third-party request).
import "@fontsource/fredoka/500.css";
import "@fontsource/fredoka/600.css";
import "@fontsource/atkinson-hyperlegible/400.css";
import "@fontsource/atkinson-hyperlegible/700.css";

export const metadata: Metadata = {
  robots: { index: false, follow: false, noarchive: true, nosnippet: true, noimageindex: true },
};

// Route group for the shared copy of a book (SS-103): what a family share
// link opens. Read by relatives and children with no account, so it follows
// the child-screen rules: the kid look, no third-party request, no analytics.
// It reads no session and sets no cookie.
export default function SharedLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="shared">{children}</div>;
}
