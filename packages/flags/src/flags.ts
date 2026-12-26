// The closed list of feature flags (SS-36). Every flag the product reads is
// named here, with what it gates. All flags are booleans, and the safe value
// of every flag is `false`: off is what a missing provider, an unknown flag,
// an error or a timeout gives (./evaluate.ts).
//
// Flags are for staged rollouts (by environment and family cohort) and kill
// switches. They are never a place for a parent's setting about a child: the
// per-child AI level stays in D1 (packages/db `getAiLevelForPage`), and the
// AI flags below can only turn AI off on top of it, never raise a child above
// the level their parent chose.
//
// Flag keys match the flag keys in Cloudflare Flagship: one Flagship app per
// deployed APP_ENV (dev, staging, production), each with every flag below,
// off by default (docs/feature-flags.md).

export interface FlagDefinition {
  /** What turning it off does, for the docs and the flag's description in Flagship. */
  readonly description: string;
  /**
   * `killSwitch`: stays on in normal operation and is turned off in an
   * incident. `rollout`: turned on step by step, by environment and then by
   * family cohort (percentage rollout on the family context).
   */
  readonly purpose: "killSwitch" | "rollout";
}

export const flagDefinitions = {
  "ai-helpers": {
    description: "Every AI helper. Off stops all AI calls, for every family, whatever their AI level.",
    purpose: "killSwitch",
  },
  "ai-story-coach": {
    description: "Story Coach questions. Off stops Story Coach only.",
    purpose: "rollout",
  },
  "ai-word-helper": {
    description: "Word helper (spelling and stronger-word hints). Off stops the word helper only.",
    purpose: "rollout",
  },
  "ai-read-aloud": {
    description: "Read-aloud (computer voice). Off stops read-aloud only.",
    purpose: "rollout",
  },
  "ai-magic-polish": {
    description: "Magic Polish. Off stops Magic Polish only; the child's own drawing is untouched.",
    purpose: "rollout",
  },
  "ai-parent-writing-help": {
    description: "Parent-mode writing help (structure, rhyme, editing ideas on a parent-authored page). Off stops it only.",
    purpose: "rollout",
  },
  "ai-page-ideas": {
    description: "AI page ideas (one idea per page from the author's own story plan). Off stops them only; ideas already chosen stay.",
    purpose: "rollout",
  },
  "ai-page-draft": {
    description: "AI drafts of page words, one page (SS-235) or every empty page at once (SS-238), for the parent of a parent-written book. Off stops them only.",
    purpose: "rollout",
  },
  "ai-storylines": {
    description: "AI storylines in the planner (a few plots to pick from, made from the author's character, setting and kind of story). Off stops them only; parts already picked stay.",
    purpose: "rollout",
  },
  "ai-page-picture": {
    description: "AI page pictures (a storybook picture from the words on a page). Off stops them only; pictures already in a book stay.",
    purpose: "rollout",
  },
  // SS-107. Not an AI helper: a safety check, run whatever the child's AI
  // level. Off is still the safe value: nothing is sent to the moderation
  // vendor, so no image passes moderation, and an image that must pass it
  // before anyone sees it (an upload, an AI image) stays hidden.
  "image-moderation": {
    description:
      "Image moderation (Azure AI Content Safety) of uploads, drawings and AI images. Off sends no image to the vendor; images that must pass moderation stay hidden.",
    purpose: "rollout",
  },
  // SS-74. Photo upload of paper drawings. Off by default and must stay off
  // until upload-time hash matching (SS-108) is live: the interim legal
  // positions say photo upload doesn't launch before it. Not an AI helper.
  "paper-drawing-upload": {
    description:
      "Uploading photos or scans of paper drawings. Off hides \"Photo of paper\" and refuses new uploads; drawings already uploaded stay as they are.",
    purpose: "rollout",
  },
  // SS-72. Voice typing (Azure AI Speech, real-time speech-to-text only).
  // Not an AI helper (user decision 2026-12-19, option 2a): the child's AI
  // level and the `ai-helpers` kill switch don't apply. Off sends no audio
  // anywhere and hides the mic; typing is always there.
  "voice-to-text": {
    description: "Voice typing (Azure AI Speech, real-time). Off hides the mic and sends no audio to the vendor; typing still works.",
    purpose: "rollout",
  },
  // SS-103. Private family share links. Not an AI helper. Off by default and
  // staging-only until the attorney answers Q3 (is a private link a COPPA
  // disclosure?): off hides the feature, refuses new links and stops every
  // existing link's page.
  "family-share-links": {
    description: "Private family share links. Off refuses new links and closes the page of every existing one; turning links off still works.",
    purpose: "rollout",
  },
} as const satisfies Readonly<Record<string, FlagDefinition>>;

export type FlagKey = keyof typeof flagDefinitions;

export const flagKeys = Object.keys(flagDefinitions) as FlagKey[];

export function isFlagKey(value: unknown): value is FlagKey {
  return typeof value === "string" && Object.hasOwn(flagDefinitions, value);
}

/** The value every flag takes when it can't be evaluated. Never change it. */
export const safeFlagValue = false;
