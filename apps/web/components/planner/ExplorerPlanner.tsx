"use client";

import { useState, type ReactNode } from "react";
import { emptyExplorerPlan, isBoardReady, setCharacter, setSetting, toggleStoryType } from "@/lib/planner/explorer-plan";
import { type AnyBoardPlan, isParentPlan, parentTemplateInfo, setTemplate, templateOf } from "@/lib/planner/parent-plan";
import { PlanHero } from "./PlanHero";
import { PlotBoard } from "./PlotBoard";
import { CharacterCard, SettingCard } from "./StoryCards";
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
 * The look (SS-228): pictures start as pencil sketches and the writer's own
 * answers colour them in. The pictures are decoration, so no answer is ever
 * needed for them and nothing counts how many are done.
 */
export function ExplorerPlanner({
  initialPlan = emptyExplorerPlan,
  onPlanChange,
  whenReady,
  newId = () => crypto.randomUUID(),
}: {
  initialPlan?: AnyBoardPlan;
  onPlanChange?: (plan: AnyBoardPlan) => void;
  /** Shown under the board once it has a character and a card in each part (making the pages, SS-70). */
  whenReady?: (plan: AnyBoardPlan) => ReactNode;
  /** Tests pass fixed IDs. */
  newId?: () => string;
}) {
  const [plan, setPlan] = useState<AnyBoardPlan>(initialPlan);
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
      <PlotBoard plan={plan} update={update} newId={newId} />
      {whenReady && isBoardReady(plan) ? whenReady(plan) : null}
    </div>
  );
}
