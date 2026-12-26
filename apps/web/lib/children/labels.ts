import type { AgeBand, AiLevel } from "@storybook-studio/db/access";

// Labels for the child profile screens (SS-63).

/** The age band sets the mode (product plan §1). */
export const ageBandLabels: Readonly<Record<AgeBand, { mode: string; ages: string; about: string }>> = {
  "5-8": { mode: "Junior", ages: "ages 5–8", about: "Picture cards, one step at a time: a hero, a place, a problem, a fix and an ending." },
  "9-12": { mode: "Explorer", ages: "ages 9–12", about: "A story board with a character sheet, a setting, a type of story, and a beginning, middle and end." },
};

/** The levels' names. What each one includes is in ./aiHelp.ts (SS-220). */
export const aiLevelLabels: Readonly<Record<AiLevel, { name: string }>> = {
  off: { name: "Off" },
  light: { name: "Light" },
  full: { name: "Full" },
};

/** Labels for the AI helpers and voice typing (SS-72) in the AI-use log (SS-82). */
export const aiFeatureLabels: Readonly<Record<string, string>> = {
  story_coach: "Story Coach",
  word_helper: "Word helper",
  read_aloud: "Hear my page",
  magic_polish: "Magic Polish",
  parent_writing_help: "Writing help for you",
  page_ideas: "Page ideas",
  page_draft: "Page drafts",
  storylines: "Storylines",
  story_draft: "Story drafts",
  page_picture: "Page pictures",
  voice_to_text: "Voice typing",
  word_helper_accepted: "Word helper suggestion used",
  draft_kept: "Draft added to a page",
};
