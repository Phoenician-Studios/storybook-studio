import type { Metadata } from "next";
import type { ReactNode } from "react";
import { FormErrors } from "@/components/forms/FormErrors";
import { OutdatedPageNotice } from "@/components/outdated/OutdatedPageNotice";
import { CspBoundary } from "@/components/security/CspBoundary";
import "./globals.css";

export const metadata: Metadata = {
  title: {
    default: "Storybook Studio",
    template: "%s · Storybook Studio",
  },
  description: "Kids write and illustrate their own storybooks.",
};

// Root layout. Keep it free of third-party scripts, pixels and fonts: child
// screens render inside it.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body className="min-h-screen font-sans">
        <CspBoundary />
        <FormErrors />
        <OutdatedPageNotice />
        {children}
      </body>
    </html>
  );
}
