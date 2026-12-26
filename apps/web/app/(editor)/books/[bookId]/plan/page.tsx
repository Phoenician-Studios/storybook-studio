import { AccessDeniedError, getBook, getChildProfile, getStoryPlan, type AccessContext, type StoryPlanView } from "@storybook-studio/db/access";
import { isStoryPageCount } from "@storybook-studio/book-layout";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { SavedPlanner } from "@/components/planner/SavedPlanner";
import { currentChild, currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { loadPageIdeasView } from "@/lib/pageIdeas/view";
import { emptyExplorerPlan } from "@/lib/planner/explorer-plan";
import { emptyParentPlan } from "@/lib/planner/parent-plan";
import { plannerPlanFrom, type PlannerPlan } from "@/lib/planner/plans";
import { emptyJuniorPlan } from "@/lib/planner/story-plan";
import { loadStoryDraftView } from "@/lib/storyDraft/view";
import { loadStorylinesView } from "@/lib/storylines/view";

export const metadata: Metadata = { title: "Story planner" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

// One book's story planner (SS-67). The actor is the verified session (the
// kid-mode child first, else the parent); the plan is read through the policy
// layer as the book (`book.read`), and saved as `book.update` by the server
// action. Someone else's book and a missing one both show "not found".
// Parent mode (SS-69): the parent board with its templates is for the
// family's parent on a book in parent mode; a child who opens it only sees
// that a grown-up is planning this story (saving it is refused in the data layer too).
// Once the book leaves parent mode, the saved board opens as an Explorer board.
export default async function BookPlanPage({ params }: { params: Promise<{ bookId: string }> }) {
  const { bookId } = await params;
  const actor = (await currentChild()) ?? (await currentParent());
  if (!actor) redirect("/kids");
  const { db } = await getBindings();
  const ctx: AccessContext = { db, actor };
  let saved: StoryPlanView | null;
  let parentMode: boolean;
  let familyId: string;
  try {
    saved = await getStoryPlan(ctx, bookId);
    const book = await getBook(ctx, bookId);
    parentMode = book.mode === "parent";
    familyId = book.familyId;
  } catch (error) {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  }

  if (saved?.structure === "parent_board" && parentMode && actor.kind !== "parent") {
    return (
      <div className="min-h-screen bg-paper-kid">
        <main className="mx-auto max-w-5xl p-6 font-body text-ink">
          <p className="rounded-[22px] bg-white p-5 text-[20px]">A grown-up is planning this story.</p>
        </main>
      </div>
    );
  }

  let plan: PlannerPlan;
  if (saved) plan = plannerPlanFrom(saved, parentMode);
  else if (actor.kind === "parent" && parentMode) plan = emptyParentPlan;
  else plan = (await startsAsExplorer(ctx)) ? emptyExplorerPlan : emptyJuniorPlan;

  // None needs another's answer, so they load together (SS-236).
  const [pageIdeas, storylines, storyDraft] = await Promise.all([
    // AI page ideas (SS-234): at AI level Full, while the helper is on, or ideas already in use.
    loadPageIdeasView(ctx, familyId, saved),
    // AI storylines (SS-239), on the boards: the button at AI level Full, and the label their cards keep.
    plan.structure === "junior_spine" ? undefined : loadStorylinesView(ctx, familyId, bookId),
    // AI drafts of the empty pages (SS-238, SS-240), once the plan has made some.
    saved?.pageCount != null ? loadStoryDraftView(ctx, familyId, bookId) : undefined,
  ]);

  // The boards are wider than the Junior cards: three parts side by side (SS-228).
  const frame = plan.structure === "junior_spine" ? "max-w-5xl p-6" : "max-w-6xl px-3 py-4 sm:p-6";
  return (
    <div className={`min-h-screen ${plan.structure === "parent_board" ? "bg-paper" : "bg-paper-kid"}`}>
      <main className={`mx-auto font-body text-ink ${frame}`}>
        <SavedPlanner
          bookId={bookId}
          initialPlan={plan}
          pageCount={saved?.pageCount != null && isStoryPageCount(saved.pageCount) ? saved.pageCount : null}
          pageIdeas={pageIdeas}
          storylines={storylines}
          storyDraft={storyDraft}
        />
      </main>
    </div>
  );
}

/**
 * A new plan's planner, from the product plan's modes (§2): Junior for
 * children 5 to 8, Explorer for 9 to 12. A grown-up gets the Explorer board
 * on a book that isn't in parent mode (a kid or family book), and the parent
 * board on a parent-mode one (above). A saved plan keeps its own planner.
 */
async function startsAsExplorer(ctx: AccessContext): Promise<boolean> {
  if (ctx.actor.kind !== "child") return true;
  const profile = await getChildProfile(ctx, ctx.actor.childProfileId);
  return profile.ageBand !== "5-8";
}
