import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Route group for staff sign-in, enrollment and the account page (SS-171),
// all under /admin. A static shell: each page checks the staff session
// itself. Staff only, never a child-facing screen; Turnstile on sign-in is
// the only third-party script. On staging the host is behind Cloudflare
// Access; production needs an Access application on /admin (docs/staff-auth.md).
export default function StaffLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="staff">{children}</div>;
}
