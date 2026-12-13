import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Route group for the parent (account owner) area. Sign-in, consent and the
// policy layer are added by their own tickets; this is only the shell.
export default function ParentLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="parent">{children}</div>;
}
