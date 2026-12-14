import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

// Route group for parent sign-up and sign-in (SS-60). Parent-facing only:
// the Turnstile widget loads here, never in the root layout or a child group.
export default function AccountLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="account">{children}</div>;
}
