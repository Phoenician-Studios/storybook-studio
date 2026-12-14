// The direct notice to parents (COPPA), shown in full before the parent
// gives consent (SS-61). Its `version` is stored on every consent record, so
// we can always tell which notice a parent agreed to. Change the version
// whenever the wording changes in substance: parents who consented to an
// older version are asked again.
//
// DRAFT. The copy is attorney-drafted (Legal Workplan §4, "Direct notice to
// parents" and "Consent flow copy"); this placeholder lists what COPPA asks a
// direct notice to cover, so the flow can be built and tested. Replace it
// with counsel's text before any real family sees it. Deployed environments
// can't record consent until a verification method is chosen (SS-54), so
// this draft is only ever shown in local development.

export interface NoticeSection {
  readonly heading: string;
  readonly items: readonly string[];
}

export interface DirectNotice {
  readonly version: string;
  /** True until counsel signs off the copy. The page says so on screen. */
  readonly draft: boolean;
  readonly title: string;
  readonly intro: string;
  readonly sections: readonly NoticeSection[];
}

export const directNotice: DirectNotice = {
  version: "direct-notice-2026-12-draft",
  draft: true,
  title: "Notice to parents: what we collect about your child, and why",
  intro:
    "Before your child can use Storybook Studio we need your permission. This notice explains what we would collect about your child, how we use it, who else receives it and the choices you have. Nothing about your child is collected until you agree.",
  sections: [
    {
      heading: "What we collect about your child",
      items: [
        "A nickname or first name, an age band (5–8 or 9–12) and a preset avatar. Never an email, surname, school, photo of your child or location.",
        "A picture password or PIN, stored only as a scrambled code we can’t read back.",
        "The books your child makes: their words, drawings and any photos of paper drawings you upload. Uploaded photos are deleted once the drawing is cleaned up.",
        "Voice recordings only if you turn on narration, which you are asked about separately.",
      ],
    },
    {
      heading: "How we use it",
      items: [
        "To let your child create, save and read their books, and to print the books you order.",
        "AI helpers only work from your child’s own words and drawings, and only at the level you choose for each child (Off, Light or Full).",
        "We never use your child’s information for advertising, never sell it and never let anyone train AI models on it. There are no third-party trackers on your child’s screens.",
      ],
    },
    {
      heading: "Who else receives it",
      items: [
        "Our hosting and storage providers, which keep the service running under contracts with written security commitments.",
        "Our print partner, which receives only the print file of a book you order and your shipping address.",
        "Our AI providers, only for the AI helpers you turn on, under terms that forbid training on the data or keeping it.",
        "Anyone else only when you choose to share at that moment: an invited relative, a private share link or the public gallery. Each is asked separately.",
      ],
    },
    {
      heading: "Your choices",
      items: [
        "You can review your child’s information, ask us to delete it, or withdraw this permission at any time in Settings.",
        "If you withdraw permission, we stop collecting and using your child’s information straight away. You can still see and delete what is already there.",
        "You can agree to this notice without agreeing to any of the optional extras (narration, sharing, the gallery). Those are separate choices.",
      ],
    },
    {
      heading: "How long we keep it, and how to reach us",
      items: [
        "We keep your child’s information only as long as needed to provide the service, as set out in our retention schedule. We delete it when you delete it or close your account.",
        "Operator name, address, email and phone: to be added with the attorney-drafted notice.",
      ],
    },
  ],
};
