import type { Metadata } from "next";
import { JuniorPlanner } from "@/components/planner/JuniorPlanner";

export const metadata: Metadata = { title: "Story planner" };

// A preview of the Junior story planner: nothing is loaded or saved, so this
// route has no data access. A book's saved plan is at /books/[bookId]/plan
// (SS-67). The Explorer board (SS-68) and the mode switch come later.
export default function PlannerPage() {
  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-8 font-body text-ink">
        <JuniorPlanner />
      </main>
    </div>
  );
}
