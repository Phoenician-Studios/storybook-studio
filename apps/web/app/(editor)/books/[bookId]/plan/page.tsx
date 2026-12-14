import { AccessDeniedError, getChildProfile, getStoryPlan, type AccessContext, type StoryPlanView } from "@storybook-studio/db/access";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { SavedPlanner } from "@/components/planner/SavedPlanner";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { emptyExplorerPlan } from "@/lib/planner/explorer-plan";
import type { PlannerPlan } from "@/lib/planner/plans";
import { emptyJuniorPlan } from "@/lib/planner/story-plan";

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
  const ctx: AccessContext = { db, actor };
  let saved: StoryPlanView | null;
  try {
    saved = await getStoryPlan(ctx, bookId);
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }
  let plan: PlannerPlan;
  if (saved?.structure === "explorer_board") plan = { structure: "explorer_board", answers: saved.answers };
  else if (saved) plan = { structure: "junior_spine", answers: saved.answers };
  else plan = (await startsAsExplorer(ctx)) ? emptyExplorerPlan : emptyJuniorPlan;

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

/**
 * A new plan's planner, from the product plan's modes (§2): Junior for
 * children 5 to 8, Explorer for 9 to 12. Grown-ups get the Explorer board
 * until parent templates land (SS-69). A saved plan keeps its own planner.
 */
async function startsAsExplorer(ctx: AccessContext): Promise<boolean> {
  if (ctx.actor.kind !== "child") return true;
  const profile = await getChildProfile(ctx, ctx.actor.childProfileId);
  return profile.ageBand !== "5-8";
}
