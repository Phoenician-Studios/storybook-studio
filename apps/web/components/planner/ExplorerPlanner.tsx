"use client";

import { useState, type ReactNode } from "react";
import type { AiLabelView } from "@/components/ai/types";
import { boardColumns, emptyExplorerPlan, setCharacter, setSetting, toggleStoryType } from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, isParentPlan, isPlanReady, parentTemplateInfo, setTemplate, templateOf } from "@/lib/planner/parent-plan";
import { PlanHero } from "./PlanHero";
import { PlotBoard } from "./PlotBoard";
import { CharacterCard, SettingCard } from "./StoryCards";
import { Storylines, type StorylinesControls } from "./Storylines";
import { StoryTypeStickers } from "./StoryTypeStickers";
import { TemplateShelf } from "./TemplateShelf";

/**
 * The Explorer planner (SS-68): a character sheet, a setting, story types
 * and a beginning, middle and end board. Everything typed is kept exactly as
 * entered; nothing changes the child's words.
 *
 * The parent board (SS-69) is the same board for a parent writing their own
 * book, with a template on top. A template only changes the prompts: it fills
 * in no field and no card, and there is nothing here that writes the book.
 *
 * The plot board is optional (SS-239): the character, the setting and the kind
 * of story are enough to make the pages. With AI storylines on offer, the
 * author can also pick a plot, whole or in parts, which lands on the board.
 *
 * The look (SS-228): pictures start as pencil sketches and the writer's own
 * answers colour them in. The pictures are decoration, so no answer is ever
 * needed for them and nothing counts how many are done.
 */
export function ExplorerPlanner({
  initialPlan = emptyExplorerPlan,
  onPlanChange,
  whenReady,
  storylines,
  aiLabel,
  newId = () => crypto.randomUUID(),
}: {
  initialPlan?: AnyBoardPlan;
  onPlanChange?: (plan: AnyBoardPlan) => void;
  /** Shown under the board once the plan is ready (`isPlanReady`): making the pages (SS-70). */
  whenReady?: (plan: AnyBoardPlan) => ReactNode;
  /** AI storylines (SS-239): absent when this person can't ask for them. */
  storylines?: StorylinesControls;
  /** The AI helper label for cards made from a storyline. A saved planner always passes it, so they stay labelled with AI off. */
  aiLabel?: AiLabelView;
  /** Tests pass fixed IDs. */
  newId?: () => string;
}) {
  const [plan, setPlan] = useState<AnyBoardPlan>(initialPlan);
  // Closed until it is wanted; a board with cards opens with them in view.
  const [boardOpen, setBoardOpen] = useState(() => boardColumns.some((column) => initialPlan.answers.board[column].length > 0));
  const template = templateOf(plan);
  const tips = template ? parentTemplateInfo[template] : null;
  const update = (next: AnyBoardPlan) => {
    setPlan(next);
    onPlanChange?.(next);
  };

  return (
    <div className="flex flex-col gap-5 sm:gap-6">
      <PlanHero plan={plan} />
      {isParentPlan(plan) ? <TemplateShelf picked={plan.answers.template} onPick={(next) => update(setTemplate(plan, next))} /> : null}
      <div className="grid grid-cols-1 gap-5 sm:gap-6 md:grid-cols-2">
        <CharacterCard character={plan.answers.character} tip={tips?.characterTip ?? null} onChange={(field, value) => update(setCharacter(plan, field, value))} />
        <SettingCard setting={plan.answers.setting} tip={tips?.settingTip ?? null} onChange={(field, value) => update(setSetting(plan, field, value))} />
      </div>
      <StoryTypeStickers picked={plan.answers.storyTypes} onToggle={(type) => update(toggleStoryType(plan, type))} />
      {storylines ? <Storylines plan={plan} update={update} newId={newId} onUsed={() => setBoardOpen(true)} controls={storylines} /> : null}
      <PlotBoard plan={plan} update={update} newId={newId} open={boardOpen} onToggle={() => setBoardOpen(!boardOpen)} aiLabel={aiLabel} />
      {whenReady && isPlanReady(plan) ? whenReady(plan) : null}
      {whenReady && !isPlanReady(plan) ? <p className="px-2 text-[17px]">To make your pages, add your main character’s name, where it happens and a kind of story.</p> : null}
    </div>
  );
}
