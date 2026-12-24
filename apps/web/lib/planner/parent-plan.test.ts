import { storyPageCounts } from "@storybook-studio/book-layout";
import { parentTemplates as storedTemplates } from "@storybook-studio/db/access";
import { describe, expect, it } from "vitest";
import { addCard, boardColumns, editCard, emptyExplorerPlan, setCharacter, toggleStoryType } from "./explorer-plan";
import { planToOutline } from "./outline";
import { boardPrompts, emptyParentPlan, parentTemplateInfo, parentTemplates, setTemplate, templateOf } from "./parent-plan";

describe("parent-mode templates (SS-69)", () => {
  it("offers the five templates from the product plan and the four from SS-133, the same ones the server saves", () => {
    expect(parentTemplates.map((t) => parentTemplateInfo[t].name)).toEqual([
      "Bedtime story",
      "First day of school",
      "New sibling",
      "Family history",
      "Memory book",
      "Birthday story",
      "A big first",
      "Family trip",
      "Our pet",
    ]);
    expect([...parentTemplates]).toEqual([...storedTemplates]);
  });

  it("every template has an about line, both tips and a prompt for each part of the story", () => {
    for (const t of parentTemplates) {
      const info = parentTemplateInfo[t];
      for (const line of [info.name, info.about, info.characterTip, info.settingTip, ...boardColumns.map((c) => info.prompts[c])]) expect(line.trim(), t).not.toBe("");
    }
  });

  it("the SS-133 templates don't ask for a real address, school or full name", () => {
    for (const t of ["birthday", "big_first", "family_trip", "our_pet"] as const) {
      const info = parentTemplateInfo[t];
      const text = [info.about, info.characterTip, info.settingTip, ...Object.values(info.prompts)].join(" ");
      expect(text, t).not.toMatch(/address|street|school|surname|full name|last name|phone|email/i);
    }
  });

  it("picking a template writes nothing: no field, no card, only the template changes", () => {
    for (const t of parentTemplates) {
      const picked = setTemplate(emptyParentPlan, t);
      expect(picked).toEqual({ ...emptyParentPlan, answers: { ...emptyParentPlan.answers, template: t } });
    }
  });

  it("keeps the parent's words exactly as typed, and the template, through board edits", () => {
    let plan = setTemplate(emptyParentPlan, "memory_book");
    plan = setCharacter(plan, "name", " Sam teh brave ");
    plan = editCard(addCard(plan, "middle", "m1"), "m1", "  the beach  ");
    plan = toggleStoryType(plan, "adventure");
    expect(plan.structure).toBe("parent_board");
    expect(plan.answers).toMatchObject({ template: "memory_book", character: { name: " Sam teh brave " }, board: { middle: [{ id: "m1", text: "  the beach  " }] } });
  });

  it("uses the template's prompts first, then the story type's, then the plain ones", () => {
    const typed = toggleStoryType(emptyParentPlan, "mystery");
    expect(boardPrompts(typed, "middle")).toEqual(["What clues are found? Who seems suspicious?"]);
    const templated = setTemplate(typed, "bedtime");
    for (const column of boardColumns) expect(boardPrompts(templated, column)).toEqual([parentTemplateInfo.bedtime.prompts[column]]);
    expect(boardPrompts(emptyExplorerPlan, "end")).toEqual(["How does it end?"]);
    expect(templateOf(emptyExplorerPlan)).toBeNull();
  });

  it("no one-click book: a template alone makes an outline of notes only, never page text", () => {
    for (const t of parentTemplates) {
      for (const count of storyPageCounts) {
        const outline = planToOutline(setTemplate(emptyParentPlan, t), count);
        expect(outline).toHaveLength(count);
        for (const page of outline) {
          expect(Object.keys(page).sort()).toEqual(["beat", "label", "note", "position", "startsBeat"]);
          expect(Object.values(parentTemplateInfo[t].prompts)).toContain(page.note);
        }
      }
    }
  });
});
