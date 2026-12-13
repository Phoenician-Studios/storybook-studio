import type { ReactNode } from "react";

// Route group for public marketing pages. Placeholder until the marketing
// screens are built from the mockups.
export default function MarketingLayout({ children }: { children: ReactNode }) {
  return <div data-route-group="marketing">{children}</div>;
}
