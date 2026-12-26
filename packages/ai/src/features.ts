// The closed list of AI features (product plan §3.3a, §3.3b). Every AI call
// names one. A feature fixes the AI level it needs, the kind of output it
// returns and how much of the rate limit one call uses.
//
// AI levels (product plan §1, "Parents decide"): Off, Light (clean-up and
// coaching), Full (illustration enhancement, animation and page ideas). The parent sets
// the level per child; the server enforces it on every call (CLAUDE.md).

export const aiLevels = ["off", "light", "full"] as const;
export type AiLevel = (typeof aiLevels)[number];

export const aiFeatures = ["story_coach", "word_helper", "read_aloud", "magic_polish", "parent_writing_help", "page_ideas", "page_draft", "storylines", "story_draft", "page_picture"] as const;
export type AiFeature = (typeof aiFeatures)[number];

export type AiOutputKind = "text" | "image" | "audio";

export interface AiFeatureSpec {
  /** The lowest AI level that allows this feature. Never "off". */
  readonly minimumLevel: Exclude<AiLevel, "off">;
  readonly outputKind: AiOutputKind;
  /** Rate-limit units one call uses (image generation costs more). */
  readonly rateLimitCost: number;
}

export const aiFeatureSpecs: Readonly<Record<AiFeature, AiFeatureSpec>> = {
  // Questions only, never the child's sentence (SS-77).
  story_coach: { minimumLevel: "light", outputKind: "text", rateLimitCost: 1 },
  // Spelling and "a stronger word" suggestions the child taps to accept.
  word_helper: { minimumLevel: "light", outputKind: "text", rateLimitCost: 1 },
  // Reads the child's own page aloud ("Computer voice").
  read_aloud: { minimumLevel: "light", outputKind: "audio", rateLimitCost: 2 },
  // Polished versions of the child's drawing; the original is always kept (SS-83).
  magic_polish: { minimumLevel: "full", outputKind: "image", rateLimitCost: 5 },
  // Parent mode only (SS-80): structure, rhyme and editing ideas on one page
  // or a passage of the parent's own words. Never a whole book, never
  // applied by itself. Text help, like the coach: Light. On a book with no
  // child in it the level is Full (getAiLevelForPage); a child on the book
  // holds it to that child's level.
  parent_writing_help: { minimumLevel: "light", outputKind: "text", rateLimitCost: 2 },
  // One idea per page from the author's own story plan (SS-234, owner
  // decision 2026-12-24). It suggests what could happen, so Full only.
  // Offered next to the author's outline; never page text.
  page_ideas: { minimumLevel: "full", outputKind: "text", rateLimitCost: 5 },
  // Parent mode only (SS-235, owner decision 2026-12-24): a first draft of one
  // page's words from the parent's own story plan. It writes text, so Full
  // only, and never for a child. Never added to the page by itself.
  page_draft: { minimumLevel: "full", outputKind: "text", rateLimitCost: 2 },
  // A few storylines to pick from (SS-239, owner decision 2026-12-26), made
  // from the author's own character, setting and kind of story. It suggests
  // the plot, so Full only. Offered; only the author's picks reach the plan.
  storylines: { minimumLevel: "full", outputKind: "text", rateLimitCost: 5 },
  // Parent mode only (SS-238, owner decision 2026-12-26): a first draft of
  // every page that has no words yet, in one call. Full only, never for a
  // child, and each page is added only when the parent keeps it.
  story_draft: { minimumLevel: "full", outputKind: "text", rateLimitCost: 5 },
  // A storybook picture from the words on one page (SS-237, owner decision
  // 2026-12-26). Offered next to the author's own drawing, never put on the
  // page by itself, and never a whole book at once.
  page_picture: { minimumLevel: "full", outputKind: "image", rateLimitCost: 5 },
};

const levelRank: Readonly<Record<AiLevel, number>> = { off: 0, light: 1, full: 2 };

/** True when a child at `level` may use `feature`. "off" allows nothing. */
export function aiLevelAllows(level: AiLevel, feature: AiFeature): boolean {
  if (level === "off") return false;
  return levelRank[level] >= levelRank[aiFeatureSpecs[feature].minimumLevel];
}
