import { disclosures, retentionSchedule, type RetentionRow } from "@storybook-studio/policy";

// The direct notice to parents (COPPA §312.4(c)(1)), shown in full before
// the parent gives consent (SS-61). Its `version` is stored on every consent
// record, so we can always tell which notice a parent agreed to. Change the
// version whenever the wording changes in substance, including a change to a
// row's `notice` sentence in the disclosures table or to the retention
// schedule: both are rendered here. Records already made keep the version
// they were made under; only new consents record the new one, and a family
// that agreed to an older version is asked again on /consent.
//
// interim-2 (SS-66): withdrawing consent deletes the child's information 30
// days later (reminders on day 1 and day 23; consenting again cancels it),
// and deleted information can stay in backups for up to 30 days. SS-163 had
// deliberately left this out until the deletion was built.
//
// interim-3 (SS-34): the retention schedule adds the AI rate-limit counters
// (IDs and counts per minute, deleted nightly).
//
// interim-4 (SS-115): the retention schedule adds what you delete yourself
// (gone from storage within 7 days, always within 30) and the sign-in
// records (kid-mode sign-ins and PIN attempts, deleted nightly once expired).
//
// interim-6 (SS-167): the safety-holds row names every kind of legal hold
// (NCMEC report, law-enforcement preservation request, lawsuit) and its
// period, says normal deletion resumes when a hold ends, and that the record
// of a hold (dates only) is deleted 3 years after.
//
// interim-7 (SS-165): the retention schedule adds deleting the whole account
// (at once; consent records and the audit log kept 3 years, order records 7
// years), and the consent-records row is now enforced after an account closes.
//
// interim-8 (SS-166): the retention schedule adds the download ZIP (the
// children's data with their drawings and recordings), deleted as soon as the
// download finishes and never kept more than 24 hours.
// interim-9 (SS-97): the print files row gets its periods (60 days after
// delivery, 90 after shipping, 30 after a cancellation) and deletion with the
// book, the child's profile or the account.
//
// interim-10 (SS-121): the retention schedule adds the live editing copy of a
// book and its saved versions (at most 50), deleted with the book.
//
// interim-11 (SS-170): the email delivery provider (Plunk) gets its own row
// among the recipients that provide the service: the parent's address and
// our emails, never child information. The hosting row no longer names email.
//
// interim-12 (SS-169): the feature-flag service (Cloudflare Flagship) gets its
// own row among the recipients that provide the service: an opaque code per
// family, never child information.
//
// interim-13 (SS-90): the retention schedule adds grown-ups' suggestions on
// a page, kept only until the child takes or dismisses them.
//
// interim-14 (SS-76): the retention schedule adds earlier versions of each
// page (version history): 90 days, the 20 most recent per page.
//
// interim-15 (SS-75): the retention schedule adds the character library
// (characters saved to reuse across the family's books, kept until removed,
// deleted with the child whose drawing it is or with the account).
//
// interim-16 (SS-74): photos of paper drawings. The photo as it arrived is
// still deleted once processed; a copy without its location or camera
// details, and the tidied-up picture, are now kept with the book (the
// `paper_drawings` row).
//
// interim-17 (SS-72): voice typing. A new choice (its own toggle) and
// recipient: the speech-to-text provider, which turns the child's spoken
// words into text as they speak and keeps neither; the retention schedule
// adds voice typing (never kept), and the AI-help record names voice typing.
//
// interim-18 (SS-103): private share links say what a link shows (the pages
// and nicknames, without author photos or personal details) and that it runs
// out after 7 days; the retention schedule adds the links' records.
//
// interim-19 (SS-105): the share links' records also say when each link was
// opened, with the kind of device and browser, never who opened it.
//
// INTERIM, pending attorney review. The content follows the interim legal
// positions (Confluence, "Interim legal positions (pre-attorney)", SS-112 and
// SS-53) and the elements §312.4(c)(1) lists. It is still draft copy: counsel
// supplies the final wording (Legal Workplan §4) before any real family sees
// it. Deployed environments can't record consent until a verification method
// is in place (SS-54), so this notice is only ever shown in local development.
//
// The recipients are generated from the disclosures table
// (@storybook-studio/policy) and the retention table from the retention
// schedule, so the notice can't drift from the gates or the jobs.

export interface NoticeSection {
  readonly heading: string;
  readonly items: readonly string[];
  /** A table shown after the items (the retention schedule). */
  readonly table?: readonly RetentionRow[];
}

export interface DirectNotice {
  readonly version: string;
  /** True until counsel signs off the copy. The page says so on screen. */
  readonly draft: boolean;
  readonly title: string;
  readonly intro: string;
  readonly sections: readonly NoticeSection[];
}

/** Shown until the company exists and has a registered address (SS-112). */
export const operatorContactPlaceholder =
  "Operator: [company name, postal address, email and phone to be added once the company is formed].";

/** Shown until the online privacy notice is published (§312.4(c)(1)(v), §312.4(d)). */
export const onlineNoticePlaceholder = "Our full privacy notice: [link to be added once it is published].";

const integralRecipients = disclosures.filter((row) => row.class === "integral").map((row) => row.notice);
const optionalRecipients = disclosures.filter((row) => row.class === "separate").map((row) => row.notice);
const neverAllowed = disclosures.filter((row) => row.class === "prohibited").map((row) => row.notice);

export const directNotice: DirectNotice = {
  version: "direct-notice-2026-12-interim-19",
  draft: true,
  title: "Notice to parents: what we collect about your child, and why",
  intro:
    "Before your child can use Storybook Studio we need your permission. This notice explains what we would collect about your child, how we use it, who else receives it, how long we keep it and the choices you have. Your consent is required: if you don’t give it, we won’t collect, use or share any information from your child.",
  sections: [
    {
      heading: "What we collect about your child",
      items: [
        "A nickname or first name, an age band (5–8 or 9–12) and a preset avatar. Never an email, surname, school, photo of your child or location.",
        "A picture password or PIN, stored only as a scrambled code we can’t read back.",
        "The books your child makes: their words, drawings and any photos of paper drawings you upload. We remove a photo’s hidden details (such as where it was taken) and keep the photo and a tidied-up copy with the book; the photo as it arrived is deleted once it is processed.",
        "Your child’s voice only if you turn on narration (recordings we keep with the book) or voice typing (turned into words as your child speaks, and never kept). You are asked about each one separately.",
      ],
    },
    {
      heading: "How we use it",
      items: [
        "To let your child create, save and read their books, and to print the books you order.",
        "AI helpers only work from your child’s own words and drawings, and only at the level you choose for each child (Off, Light or Full).",
        "To keep the service safe: we check uploads, AI output and story text for illegal or harmful content.",
      ],
    },
    {
      heading: "Who receives it to provide the service",
      items: integralRecipients,
    },
    {
      heading: "Who receives it only if you choose",
      items: [
        ...optionalRecipients,
        "Each of these is a separate choice, off until you turn it on in Settings, and you can turn it off at any time.",
      ],
    },
    {
      heading: "What we never do",
      items: neverAllowed,
    },
    {
      heading: "Your choices",
      items: [
        "You can consent to us collecting and using your child’s information without consenting to us sharing it with anyone, except the sharing above that the service needs to work.",
        "You can review your child’s information, ask us to delete it, or withdraw this permission at any time in Settings.",
        "If you withdraw permission, we stop collecting and using your child’s information straight away, and we delete all of it 30 days later. Until then you can see it, download it or delete it, and giving permission again cancels the deletion. We email you on day 1 and day 23.",
        "Deleted information can stay in our backups for up to 30 days after it is deleted, then it is gone.",
      ],
    },
    {
      heading: "How long we keep it",
      items: [
        "We keep your child’s information only as long as we need it for the reason we collected it, never indefinitely. This is our retention schedule:",
      ],
      table: retentionSchedule,
    },
    {
      heading: "How to give consent, and how to reach us",
      items: [
        "To give consent, verify that you’re a parent using the method below, then confirm that you have read this notice and agree.",
        onlineNoticePlaceholder,
        operatorContactPlaceholder,
      ],
    },
  ],
};
