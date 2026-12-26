import { aiFeatureSpecs, type AiFeature } from "@storybook-studio/ai";
import type { AiLevel } from "@storybook-studio/db/access";

// What each AI level includes, in full, for the parent choosing one (SS-220).
// Every line says what the product does today: a helper that isn't built is
// in `comingLater`, never in a level. The lowest level of each AI helper
// comes from `aiFeatureSpecs`, the same table the server enforces, so this
// page can't promise a helper at a level that refuses it.

export interface AiHelper {
  readonly key: string;
  readonly name: string;
  readonly what: string;
  /** The lowest level that includes it. */
  readonly from: Exclude<AiLevel, "off">;
}

const helper = (feature: AiFeature, name: string, what: string): AiHelper => ({ key: feature, name, what, from: aiFeatureSpecs[feature].minimumLevel });

export const aiHelpers: readonly AiHelper[] = [
  helper(
    "story_coach",
    "Story Coach",
    "Stuck on a page? Your child taps “Help me” and gets one open question about their own story, such as “What does the castle smell like?” It only asks. It never writes a sentence for them.",
  ),
  helper(
    "word_helper",
    "Word helper",
    "Looks for spelling slips and offers a stronger word for one already on the page. Your child decides each time: “Use” or “Keep mine”.",
  ),
  helper("read_aloud", "Hear my page", "A computer voice, labeled as one, reads your child’s page back to them, so they can hear how their story sounds."),
  {
    // Not an AI model, but it follows the level for now (docs/paper-drawings.md).
    key: "paper_clean_up",
    name: "Paper-drawing clean-up",
    what: "Straightens a photo of a drawing made on paper, clears the shadows and brightens the colors. Nothing is redrawn, and the original is kept.",
    from: "light",
  },
  helper(
    "parent_writing_help",
    "Writing help for you",
    "When you write a book for your child, get short ideas on structure, rhyme and editing for a page you’ve written. You choose what to do with them.",
  ),
  helper(
    "storylines",
    "Storylines to pick from",
    "From the main character, the place and the kind of story your child chose, offers three different plots. Your child picks one, mixes parts of several or makes up their own, and can change any of it.",
  ),
  helper(
    "page_ideas",
    "Page ideas",
    "Reads your child’s own story plan and offers one idea for each page, such as what could happen next and a question to answer. Your child decides whether to use them.",
  ),
  helper(
    "page_draft",
    "Page drafts",
    "Writes a first draft of one page from the author’s own story plan. Your child can ask for one in a book they write, and so can you in yours. They change it, add it or skip it. The book’s credit then says “some words drafted by AI”.",
  ),
  helper(
    "story_draft",
    "Story drafts",
    "Writes a first draft of every empty page at once, from the author’s own story plan. They change any page and choose which ones to use. They can always write every page themselves instead.",
  ),
  helper(
    "magic_polish",
    "Magic Polish",
    "Makes up to three polished versions of your child’s own drawing, and a slider sets how far they go. “Keep my drawing” is always selected first, and the original is always kept.",
  ),
  helper(
    "page_picture",
    "Page pictures",
    "Paints up to two storybook pictures from the words on a page, one page at a time, with the same characters all through the book. Nobody types a prompt. The page keeps its own drawing unless one is chosen, and the book then says an AI helper made the picture.",
  ),
];

/** What a child can do at every level, Off included. None of it uses an AI helper. */
export const alwaysIncluded: readonly string[] = [
  "Plan a story, write it and draw every page",
  "Spelling hints from a dictionary on the device",
  "Save their own drawn characters and use them on any page",
  "Design the cover, then flip through the finished book",
];

/** Planned for Full, not built (product plan §8, Phase 2). */
export const comingLater = "Character Keeper and an animated flipbook are planned for Full. They aren’t available yet.";

interface LevelCopy {
  readonly tagline: string;
  readonly intro: string;
  readonly goodFor: string;
}

export const aiLevelCopy: Readonly<Record<AiLevel, LevelCopy>> = {
  off: {
    tagline: "All their own work",
    intro: "No AI helpers at all. Every word, picture and idea comes from your child and the people making the book with them.",
    goodFor: "a first book, or a family that would rather leave AI out of it.",
  },
  light: {
    tagline: "A gentle nudge when they’re stuck",
    intro: "Help with words, and tidier photos of paper drawings. The AI helpers wait for a tap, and nothing redraws your child’s pictures.",
    goodFor: "a child with plenty of ideas who sometimes stares at a blank page.",
  },
  full: {
    tagline: "Every helper, for words and pictures",
    intro: "Everything in Light, plus plots to pick from, ideas and first drafts of the pages from your child’s own plan, polished versions of the drawings they make, and storybook pictures painted from their words. Your child always chooses what goes in the book.",
    goodFor: "a child who likes some help turning a plan into a whole story, or who’d love to see their story with storybook pictures.",
  },
};

const rank: Readonly<Record<AiLevel, number>> = { off: 0, light: 1, full: 2 };

export const helpersAt = (level: AiLevel): readonly AiHelper[] => aiHelpers.filter((h) => rank[level] >= rank[h.from]);
export const helpersNotAt = (level: AiLevel): readonly AiHelper[] => aiHelpers.filter((h) => rank[level] < rank[h.from]);
