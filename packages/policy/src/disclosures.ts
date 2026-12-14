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
// DRAFT. The classification is the Legal Workplan's working table (§2.2),
// every row [ATTORNEY]. The final data map and table come from SS-53; when
// counsel changes a row, change it here and the toggles, the gates and the
// tests follow. Where the classification is uncertain (AI processing), the
// row takes the stricter class.

/** A consent purpose other than `vpc`: one separate, non-integral disclosure. */
export type SeparateConsentPurpose = Exclude<ConsentPurpose, "vpc">;

interface DisclosureBase {
  /** Stable key for tests and docs. */
  readonly id: string;
  /** Who receives the information, or where it goes. */
  readonly recipient: string;
  /** What is disclosed. */
  readonly data: string;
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
  },
  {
    id: "payments",
    class: "integral",
    recipient: "Payment processor",
    data: "The parent's payment details (no child information)",
  },
  {
    id: "hosting",
    class: "integral",
    recipient: "Hosting, database, file storage and parent email (service providers)",
    data: "Everything the service stores, under a DPA and written security assurances",
  },
  {
    id: "ai_features",
    class: "separate",
    purpose: "ai_features",
    recipient: "AI providers (language, image and text-to-speech models), no training, minimal retention",
    data: "The child's own drawings and words, for the AI helpers a parent enables",
    title: "AI helpers",
    summary:
      "Lets the AI helpers you choose for each child (Story Coach, spelling hints, Magic Polish, read-back) send that child’s own drawings and words to our AI providers. They don’t train on them or keep them.",
    actions: [],
    otherGates: ["Every AI endpoint (packages/ai, not built yet), together with the per-child AI level"],
  },
  {
    id: "narration",
    class: "separate",
    purpose: "narration",
    recipient: "Stored voice recordings, played back to the family and the book's viewers",
    data: "Recordings of the child's voice reading their pages",
    title: "Narration recording",
    summary:
      "Lets your children record their voice for each page. Recordings are stored privately and deleted with the book, or whenever you ask.",
    actions: [],
    otherGates: ["Narration recording and upload (Phase 2, SS-19, not built yet)"],
  },
  {
    id: "co_authors",
    class: "separate",
    purpose: "co_authors",
    recipient: "Relatives you invite to co-write a book",
    data: "The invited book's pages, drawings and the children's nicknames",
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
    data: "The shared book's pages and drawings, without author photos",
    title: "Private family share links",
    summary: "Lets you create view-only links to a book for relatives. You approve each link with your grown-up PIN.",
    actions: ["book.createShareLink"],
    otherGates: [],
  },
  {
    id: "gallery",
    class: "separate",
    purpose: "gallery",
    recipient: "The public gallery (anyone)",
    data: "An approved book, with personal details removed, after human review",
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
  },
  {
    id: "third_party_tracking",
    class: "prohibited",
    recipient: "Third-party analytics, pixels, attribution or ad SDKs",
    data: "Anything",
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
