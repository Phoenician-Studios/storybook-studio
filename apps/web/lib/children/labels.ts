import type { AgeBand, AiLevel } from "@storybook-studio/db/access";

// Labels for the child profile screens (SS-63).

/** The age band sets the mode (product plan §1). */
export const ageBandLabels: Readonly<Record<AgeBand, { mode: string; ages: string }>> = {
  "5-8": { mode: "Junior", ages: "ages 5–8" },
  "9-12": { mode: "Explorer", ages: "ages 9–12" },
};

// Copy from the Settings mockup board ("AI help for each child"). `summary`
// is the legend under the levels; `description` is the note shown with a
// child's current level.
export const aiLevelLabels: Readonly<Record<AiLevel, { name: string; summary: string; description: string }>> = {
  off: {
    name: "Off",
    summary: "Drawing, writing, read-aloud of their own words. No AI calls at all.",
    description: "AI is off. They can still draw, write, hear their own words read aloud and print books.",
  },
  light: {
    name: "Light",
    summary: "Story Coach questions, spelling hints, read-back, paper-drawing clean-up.",
    description: "Story Coach asks questions when they’re stuck, spelling hints wait for a tap, and paper drawings get cleaned up. No illustration changes.",
  },
  full: {
    name: "Full",
    summary: "Light, plus Magic Polish, Character Keeper and the animated flipbook.",
    description: "Everything in Light, plus Magic Polish of their drawings (original always kept), Character Keeper and the animated flipbook.",
  },
};

/** Labels for the AI helpers and voice typing (SS-72) in the AI-use log (SS-82). */
export const aiFeatureLabels: Readonly<Record<string, string>> = {
  story_coach: "Story Coach",
  word_helper: "Spelling hints",
  read_aloud: "Read-back",
  magic_polish: "Magic Polish",
  parent_writing_help: "Grown-up writing help",
  voice_to_text: "Voice typing",
  word_helper_accepted: "Word helper suggestion used",
};
