import { AccessDeniedError, getStoryPlan, type StoryPlanView } from "@storybook-studio/db/access";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { SavedPlanner } from "@/components/planner/SavedPlanner";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { emptyJuniorPlan, type StoryPlan } from "@/lib/planner/story-plan";

export const metadata: Metadata = { title: "Story planner" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

// One book's story planner (SS-67). The actor is the verified session (the
// kid-mode child first, else the parent); the plan is read through the policy
// layer as the book (`book.read`), and saved as `book.update` by the server
// action. Someone else's book and a missing one both show "not found".
export default async function BookPlanPage({ params }: { params: Promise<{ bookId: string }> }) {
  const { bookId } = await params;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const { db } = await getBindings();
  let saved: StoryPlanView | null;
  try {
    saved = await getStoryPlan({ db, actor }, bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  const plan: StoryPlan = saved ? { structure: saved.structure, answers: saved.answers } : emptyJuniorPlan;

  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto max-w-5xl p-6 font-body text-ink">
        <SavedPlanner
          bookId={bookId}
          initialPlan={plan}
          pageCount={saved?.pageCount != null && isStoryPageCount(saved.pageCount) ? saved.pageCount : null}
        />
      </main>
    </div>
  );
}
