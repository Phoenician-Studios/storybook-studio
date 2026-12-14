import type { Metadata } from "next";
import { SignOutButton } from "@/components/account/SignOutButton";

export const metadata: Metadata = { title: "Family" };

// Placeholder for the family bookshelf (a later ticket). The (parent) layout
// lets only a signed-in, verified parent reach it (SS-60).
export default function FamilyPage() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Family</h1>
      <p className="mt-4 text-sm text-slate-600">You’re signed in. The family bookshelf comes with a later ticket.</p>
      <div className="mt-6">
        <SignOutButton />
      </div>
    </main>
  );
}
