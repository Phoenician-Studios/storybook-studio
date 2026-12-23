import type { ReactNode } from "react";
import { SettingsNav } from "@/components/parent/ParentNav";

// The settings menu beside each settings page (SS-216), from the Settings
// mockup board. No data: each page checks the session and the policy layer.
export default function SettingsLayout({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-x-8 px-4 pt-6 sm:px-8 md:flex-row md:items-start">
      <SettingsNav />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}
