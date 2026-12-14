import type { Metadata } from "next";
import { JuniorPlanner } from "@/components/planner/JuniorPlanner";

export const metadata: Metadata = { title: "Story planner" };

// The Junior story planner. Nothing is loaded or saved yet: plans are stored
// once child profiles land (SS-63), so this route has no data access. The
// Explorer board (SS-68) and the mode switch from the child profile come later.
export default function PlannerPage() {
  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto max-w-5xl p-6 font-body text-ink">
        <JuniorPlanner />
      </main>
    </div>
  );
}
