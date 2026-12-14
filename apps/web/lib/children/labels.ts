import type { AgeBand, AiLevel } from "@storybook-studio/db/access";

// Labels for the child profile screens (SS-63).

/** The age band sets the mode (product plan §1). */
export const ageBandLabels: Readonly<Record<AgeBand, { mode: string; ages: string }>> = {
  "5-8": { mode: "Junior", ages: "ages 5–8" },
  "9-12": { mode: "Explorer", ages: "ages 9–12" },
};

// Copy from the Settings mockup board ("AI help for each child").
export const aiLevelLabels: Readonly<Record<AiLevel, { name: string; summary: string }>> = {
  off: { name: "Off", summary: "Drawing, writing, read-aloud of their own words. No AI calls at all." },
  light: { name: "Light", summary: "Story Coach questions, spelling hints, read-back, paper-drawing clean-up." },
  full: { name: "Full", summary: "Light, plus Magic Polish, Character Keeper and the animated flipbook." },
};
