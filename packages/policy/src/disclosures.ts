import type { Action } from "./actions";
import type { ConsentPurpose } from "./resources";

// The integral vs. separate-consent table (SS-62). One row per vendor or flow
// that receives, or makes available, a child's information. COPPA lets a
// service disclose what is integral to it under VPC alone (with notice);
// every other disclosure needs its own consent, one toggle per purpose, never
// bundled (CLAUDE.md; Legal Workplan §2.2).
//
// This table is the single source for the separate-consent toggles: the
// parent settings screen renders one toggle per `separate` row, the policy
// (./can.ts) refuses each row's `actions` while its toggle is off, and the
// data-access layer only records consent for these purposes.
//
// The direct notice (apps/web/lib/consent/notice.ts) lists recipients from
// this table too, from each row's `notice` sentence, so the notice and the
// gates can't drift apart (SS-163). A change to a row's `notice` sentence,
// or a new row, is a change to the notice in substance: bump its version.
//
// INTERIM, pending attorney review. The classification follows the interim
// legal positions (Confluence, "Interim legal positions (pre-attorney)",
// SS-53), which keep the Legal Workplan's table (§2.2) and add the safety,
// legal-report and advertising/sale rows. When counsel changes a row, change
// it here and the toggles, the gates, the notice and the tests follow.
//
// Not in this table: marketing email to the parent. It uses only the
// parent's own email, never child data, so it is a parent-account opt-in
// (off by default, CAN-SPAM), not a consent purpose (SS-53).

/** A consent purpose other than `vpc`: one separate, non-integral disclosure. */
export type SeparateConsentPurpose = Exclude<ConsentPurpose, "vpc">;

interface DisclosureBase {
  /** Stable key for tests and docs. */
  readonly id: string;
  /** Who receives the information, or where it goes. */
  readonly recipient: string;
  /** What is disclosed. */
  readonly data: string;
  /**
   * The sentence the direct notice shows for this row (§312.4(c)(1)(iv)):
   * the recipients by name or specific category, and the purpose. Draft
   * copy until counsel's (Legal Workplan §4).
   */
  readonly notice: string;
}

/** Integral to the service: covered by VPC and the direct notice, no toggle. */
export interface IntegralDisclosure extends DisclosureBase {
  readonly class: "integral";
}

/** Not integral: off until the parent turns its toggle on. */
export interface SeparateDisclosure extends DisclosureBase {
  readonly class: "separate";
  /** The consent purpose its toggle records (`consent_record.purpose`). */
  readonly purpose: SeparateConsentPurpose;
  /** The toggle's label on the parent settings screen. Draft copy until counsel's (Legal Workplan §4). */
  readonly title: string;
  /** One or two sentences under the label: what turning it on allows. Draft copy. */
  readonly summary: string;
  /** Policy actions refused for the family while the toggle is off. */
  readonly actions: readonly Action[];
  /**
   * Server-side gates outside the policy's actions, for the docs and the
   * access review (for example the analytics writer, or features that don't
   * exist yet and must check this purpose when they are built).
   */
  readonly otherGates: readonly string[];
}

/** Never allowed, with or without consent. Listed so nobody adds it by mistake. */
export interface ProhibitedDisclosure extends DisclosureBase {
  readonly class: "prohibited";
}

export type Disclosure = IntegralDisclosure | SeparateDisclosure | ProhibitedDisclosure;

export const disclosures: readonly Disclosure[] = [
  {
    id: "print_shipping",
    class: "integral",
    recipient: "Print-on-demand printer and carrier",
    data: "The print PDF of an approved book and the parent's shipping address",
    notice:
      "Our print partner and the delivery carrier, to print and ship the books you order. They receive only the print file of that book (with the authors’ nicknames) and your shipping address.",
  },
  {
    id: "payments",
    class: "integral",
    recipient: "Payment processor",
    data: "The parent's payment details (no child information)",
    notice: "Our payment processor, to take your payments. It receives your payment details only, never your child’s information.",
  },
  {
    id: "hosting",
    class: "integral",
    recipient: "Hosting, database and file storage (service providers)",
    data: "Everything the service stores, under a DPA and written security assurances",
    notice:
      "Our hosting, database and file-storage providers (service providers), to run the service. They act only on our instructions, under contracts with written security commitments.",
  },
  {
    // SS-170: Plunk (useplunk.com) sends the account and retention emails to
    // the parent. It receives the parent's address and the email itself; our
    // emails carry no child content (no nicknames, titles, drawings or story
    // text), so no child information reaches it. A processor under its DPA
    // (EU hosted, no sale, no training); it also screens a sample of outgoing
    // email for phishing with an AI model it routes through OpenRouter, as
    // its own controller (docs/email.md). Interim terms check, pending
    // attorney review.
    id: "parent_email",
    class: "integral",
    recipient: "Email delivery provider (Plunk), a service provider",
    data: "The parent's email address and the account and deletion-warning emails we send it (no child information)",
    notice:
      "Our email delivery provider, to send you account emails and the reminders before we delete anything. It receives your email address and those emails, which never include your child’s name, books or drawings.",
  },
  {
    // SS-169: Cloudflare Flagship, our feature-flag service (staged rollouts
    // and kill switches), evaluated on the server through a Workers binding.
    // It receives an opaque key per family (an HMAC-SHA-256 of the family ID
    // under a server secret, which it can't reverse) and the environment
    // name. No child, name, email, IP, user agent or raw ID, so no child
    // information reaches it. Cloudflare is already our host (the `hosting`
    // row) and acts as our service provider. Interim, pending attorney review.
    id: "feature_flags",
    class: "integral",
    recipient: "Feature-flag service (Cloudflare Flagship), a service provider",
    data: "An opaque, keyed code for the family and the environment name (no child information)",
    notice:
      "Our feature-flag service, to switch features on gradually and off quickly. It receives only a code for your family that it can’t turn back into your account, never your child’s information.",
  },
  {
    // Internal operations under §312.2 (security, integrity, legal
    // compliance), so no toggle. These vendors must be service providers on
    // terms that rule out training (SS-53, SS-108).
    id: "safety_moderation",
    class: "integral",
    recipient: "Safety moderation providers: image hash matching, content-safety APIs and AI-output moderation",
    data: "Uploaded images, AI output and story text, checked for illegal or harmful content",
    notice:
      "Our safety providers (image hash matching, content-safety checks and moderation of AI output), to keep the service safe and find illegal content. They check uploads, AI output and story text, and don’t keep or train on them.",
  },
  {
    // Required by law, so no toggle: §312.5(c) safety and legal exceptions,
    // 18 U.S.C. §2258A for apparent CSAM (SS-53, SS-108, SS-109).
    id: "legal_reports",
    class: "integral",
    recipient: "NCMEC, state child protective services and law enforcement",
    data: "Apparent child sexual abuse material and credible disclosures of abuse or danger, with the records the law requires",
    notice:
      "The National Center for Missing & Exploited Children (NCMEC), child protective services or law enforcement, only where the law requires us to report, or to protect a child’s safety.",
  },
  {
    // Separate as a product choice, not because the law requires it. AI
    // processing isn't on §312.2's closed internal-operations list, so the
    // vendor is likely a third party, but the disclosure is probably integral
    // once a parent enables a feature (VPC plus notice would be the legal
    // minimum). We keep the stricter toggle, which also matches "Parents
    // decide", alongside the per-child AI level (SS-53, interim).
    id: "ai_features",
    class: "separate",
    purpose: "ai_features",
    recipient: "AI providers (language, image and text-to-speech models), no training, minimal retention",
    data: "The child's own drawings and words, for the AI helpers a parent enables",
    notice:
      "Our AI providers (language, image and text-to-speech models), only for the AI helpers you turn on, to answer your child’s own words and drawings. Their terms forbid training on the data, and they keep it as briefly as possible.",
    title: "AI helpers",
    summary:
      "Lets the AI helpers you choose for each child (Story Coach, spelling hints, Magic Polish, read-back) send that child’s own drawings and words to our AI providers. They don’t train on them or keep them.",
    actions: ["aiQuota.consume", "aiAccess.read", "page.useParentWritingHelp", "aiUse.record", "aiModeration.flag", "aiVersion.save", "aiVersion.choose", "magicPolish.request", "magicPolish.run"],
    otherGates: ["The AI client (packages/ai, SS-34) on every AI call: its access check reads this consent and the per-child AI level (SS-82)"],
  },
  {
    id: "narration",
    class: "separate",
    purpose: "narration",
    recipient: "Stored voice recordings, played back to the family and the book's viewers",
    data: "Recordings of the child's voice reading their pages",
    notice:
      "Narration recordings, only if you turn narration on: stored privately by us and played to your family and to the people you share the book with.",
    title: "Narration recording",
    summary:
      "Lets your children record their voice for each page. Recordings are stored privately and deleted with the book, or whenever you ask.",
    actions: [],
    otherGates: ["Narration recording and upload (Phase 2, SS-19, not built yet)"],
  },
  {
    // SS-72 (user decision 2026-12-19, option 1A, interim): voice typing has
    // its own toggle, never bundled with the AI helpers or narration. While
    // the child (or a grown-up scribing for them) speaks, the audio goes to
    // the speech vendor's real-time recognition and comes back as words. It
    // is never stored by us or by the vendor (real-time mode keeps no audio
    // or text; batch transcription, which stores data, is never used). It
    // may be integral under the amended rule's audio-file exception
    // (16 CFR 312.5(c)(9)), but we keep the stricter toggle. [ATTORNEY]
    id: "voice_input",
    class: "separate",
    purpose: "voice_input",
    recipient: "Speech-to-text provider (Azure AI Speech, real-time recognition), no training, no retention",
    data: "The child's voice while they dictate their page's words, turned into text and not kept",
    notice:
      "Our speech-to-text provider, only if you turn voice typing on: it turns your child’s spoken words into text while they speak. Neither we nor the provider keep the recording or the text, and the provider may not train on them.",
    title: "Voice typing",
    summary:
      "Lets your children (or you, writing for them) say a page’s words instead of typing them. The sound is turned into text as they speak and isn’t recorded or kept.",
    actions: ["page.dictate"],
    otherGates: ["The speech endpoint (apps/web, SS-72) also needs the `voice-to-text` flag and a speech vendor with signed terms"],
  },
  {
    id: "co_authors",
    class: "separate",
    purpose: "co_authors",
    recipient: "Relatives you invite to co-write a book",
    data: "The invited book's pages, drawings and the children's nicknames",
    notice: "Relatives you invite to co-write a book, only if you turn invites on: they see that one book and the authors’ nicknames.",
    title: "Invited co-authors",
    summary:
      "Lets you invite a relative to write and draw in a book you pick. They see only that book and can’t publish, print or message your children. Turning this off ends every invite’s access at once.",
    actions: ["book.inviteCoAuthor"],
    otherGates: ["Every co-author action, checked in decide() (packages/policy/src/can.ts)"],
  },
  {
    id: "share_links",
    class: "separate",
    purpose: "share_links",
    recipient: "Anyone holding a private, view-only share link you create",
    data: "The shared book's title, pages, drawings and credits (nicknames only), without author photos or personal details",
    notice:
      "The public: anyone who has a private share link you create, only if you turn share links on. They can view that book’s pages and the authors’ nicknames, without author photos or personal details, until the link runs out after 7 days or you turn it off.",
    title: "Private family share links",
    summary:
      "Lets you create view-only links to a book for relatives. You approve each link with your grown-up PIN. Links stop working after 7 days and never show author photos. Turning this off ends every link at once.",
    actions: ["book.createShareLink", "book.viewShared"],
    otherGates: ["Turning it off revokes every link of the family (trigger in migration 0039, packages/db)", "The `family-share-links` flag (apps/web, SS-103)"],
  },
  {
    id: "gallery",
    class: "separate",
    purpose: "gallery",
    recipient: "The public gallery (anyone)",
    data: "An approved book, with personal details removed, after human review",
    notice:
      "The public: anyone visiting the public gallery, only if you turn gallery requests on and approve that book. We remove personal details and a person reviews it first.",
    title: "Public gallery requests",
    summary:
      "Lets you ask for a book to appear in the public gallery. You approve each book, we remove personal details and a person reviews it. No likes or comments.",
    actions: ["book.publishToGallery"],
    otherGates: [],
  },
  {
    id: "analytics",
    class: "separate",
    purpose: "analytics",
    recipient: "Our own product metrics (Workers Analytics Engine), first-party only",
    data: "Counts of product events, with no IDs, content or device details",
    notice:
      "Our own product metrics, only if you turn analytics on: anonymous counts of product events, with no IDs, names or content, kept by us and shared with no one.",
    title: "Product analytics",
    summary:
      "Lets us count anonymous product events (for example “a book was finished”) to improve Storybook Studio. No IDs, names or content, and nothing from a third party.",
    actions: [],
    otherGates: ["recordProductEvent (packages/observability) writes nothing without it"],
  },
  {
    id: "ai_training",
    class: "prohibited",
    recipient: "Any vendor that trains on our data",
    data: "Anything",
    notice: "We never let anyone, including us, train AI models on your child’s information.",
  },
  {
    id: "third_party_tracking",
    class: "prohibited",
    recipient: "Third-party analytics, pixels, attribution or ad SDKs",
    data: "Anything",
    notice: "We never put third-party trackers, pixels or ad tools on your child’s screens.",
  },
  {
    // Not integral under the FTC's 2025 preamble (90 FR 16950): disclosure
    // for monetary or other consideration or for advertising (SS-53).
    id: "advertising_or_sale",
    class: "prohibited",
    recipient: "Advertisers, data brokers or anyone paying for child data",
    data: "Anything",
    notice: "We never sell your child’s information or use it for advertising.",
  },
];

/** The separate-consent rows, in display order: one toggle each. */
export const separateConsentToggles: readonly SeparateDisclosure[] = disclosures.filter(
  (row): row is SeparateDisclosure => row.class === "separate",
);

/** The purposes that have a toggle. */
export const separateConsentPurposes: readonly SeparateConsentPurpose[] = separateConsentToggles.map((row) => row.purpose);

export function isSeparateConsentPurpose(value: string): value is SeparateConsentPurpose {
  return (separateConsentPurposes as readonly string[]).includes(value);
}

/** The separate consents `action` needs, from the table. Empty for most actions. */
export function separateConsentsFor(action: Action): readonly SeparateConsentPurpose[] {
  return separateConsentToggles.filter((row) => row.actions.includes(action)).map((row) => row.purpose);
}
