import type { Metadata } from "next";

export const metadata: Metadata = { title: "Family" };

export default function FamilyPage() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-semibold">Family</h1>
      <p className="mt-4 text-sm text-slate-600">Placeholder page (SS-30 scaffold).</p>
    </main>
  );
}
