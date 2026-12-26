// Allowed values for the schema's enum columns. Each one is enforced twice:
// in TypeScript (Drizzle `text({ enum })`) and in the database (a CHECK
// constraint built with `oneOf`). Changing a list needs a new migration.

/** Junior (5–8) and Explorer (9–12) age modes. Product plan §1. */
export const ageBands = ["5-8", "9-12"] as const;

/**
 * How much AI help a child gets, set by the parent per child (product plan
 * §1 "Parents decide", §6). Off: no AI calls. Light: clean-up and coaching.
 * Full: also illustration enhancement and animation. Stored with the profile
 * (SS-63); every AI endpoint enforces it on the server (SS-82).
 */
export const aiLevels = ["off", "light", "full"] as const;

export const parentRoles = ["owner", "guardian"] as const;

/** kid-authored, parent-authored, co-authored (family book). Product plan §2. */
export const bookModes = ["kid", "parent", "co"] as const;

export const bookStatuses = ["draft", "review", "approved", "printed"] as const;

export const contributorRoles = ["writer", "illustrator", "editor"] as const;

/** Page layouts. Product plan §3.2. */
export const pageLayouts = ["full_bleed", "picture_top", "text_only", "spread"] as const;

/** Story pages in the outline. Product plan §3.1. */
export const storyPageCounts = [12, 16, 24] as const;

export const assetKinds = [
  "drawing",
  "upload",
  "narration",
  "cover_image",
  "author_image",
  "snapshot",
  "print_pdf",
] as const;

export const assetStatuses = ["pending", "ready"] as const;

/**
 * Where an image stands with image moderation (SS-107). Only `passed` and,
 * for now, `unchecked` may be shown or printed (`media/moderation.ts`,
 * `moderationAllowsDisplay`, is the one place that decides):
 *
 * - `unchecked`: not checked yet, and shown while it waits: the child's own
 *   canvas drawings, and every asset from before SS-107. Interim, pending
 *   the user's decision on drawings while moderation is switched off.
 * - `held`: must pass moderation before anyone sees or prints it: uploads
 *   (photos of paper drawings, SS-74) and AI images (SS-83). While
 *   moderation is switched off they stay held.
 * - `passed`: the moderation vendor checked it and found nothing, or a
 *   reviewer approved its flag.
 * - `blocked`: moderation flagged it. Hidden everywhere but the staff review
 *   queue, until a reviewer approves it.
 */
export const assetModerationStatuses = ["unchecked", "held", "passed", "blocked"] as const;

/**
 * A parent's screen PDF of a book (SS-104): `queued` until the print job
 * renders it, then `ready` (or `failed`, when the book can't be laid out).
 */
export const bookPdfStatuses = ["queued", "ready", "failed"] as const;

export const orderStatuses = [
  "pending_payment",
  "paid",
  "in_production",
  "shipped",
  "delivered",
  "cancelled",
  "refunded",
] as const;

/** Print products. Product plan §5. */
export const printProducts = ["softcover_8x8", "hardcover_8_5x8_5"] as const;

/**
 * A print job's state. `rendered` (SS-97): both print PDFs passed preflight
 * and are stored; vendor submission (SS-99) picks it up from there.
 */
export const printJobStatuses = [
  "queued",
  "rendering",
  "rendered",
  "preflight_failed",
  "submitted",
  "in_production",
  "shipped",
  "delivered",
  "failed",
  "cancelled",
] as const;

export const moderationSources = [
  "text_filter",
  "image_moderation",
  "ai_output",
  "user_report",
  "staff",
] as const;

/**
 * What a moderation flag is about. The text categories after `other` come
 * from AI text moderation (SS-159, packages/ai `textModerationCategories`,
 * which a test keeps inside this list).
 */
export const moderationCategories = [
  "personal_info",
  "profanity",
  "unsafe_image",
  "fan_art",
  "abuse_disclosure",
  "other",
  "sexual_content",
  "violence",
  "self_harm",
  "hate",
  "dangerous_activity",
  "grooming",
] as const;

/**
 * What a picture that passed image moderation is noted for (SS-205), so the
 * parent is shown it before approving the book. `fantasy_violence`: the
 * vendor's lowest Violence level and nothing else. A fixed code for the
 * category and severity, never anything about the picture or the child.
 */
export const assetModerationNotes = ["fantasy_violence"] as const;

export const moderationStatuses = ["open", "resolved", "dismissed"] as const;

/**
 * A reviewer's decision on a moderation flag (SS-110). `approved` and
 * `blocked` resolve the flag; `change_requested` and `escalated` keep it open.
 */
export const reviewDecisions = ["approved", "blocked", "change_requested", "escalated"] as const;

/**
 * Why a book is held for staff review apart from its open flags (SS-110).
 * `needs_review`: the retention backstop deleted a flag nobody resolved, so
 * the book stays held until a reviewer looks. `blocked`: a reviewer blocked
 * it. Only a reviewer clears either. No content, just the marker.
 */
export const reviewHolds = ["needs_review", "blocked"] as const;

/**
 * Which piece of a book's own story text a text-filter flag (source
 * `text_filter`, SS-106) is about. The flag names the field and points at the
 * book (and the page, for page text and suggestions); it never copies the text.
 */
export const moderationFields = [
  "page_text",
  "book_title",
  "cover_title",
  "back_blurb",
  "dedication",
  "suggestion",
] as const;

/**
 * What a consent record covers. `vpc` is verifiable parental consent for the
 * service itself. Every other value is a separate, non-integral disclosure
 * with its own toggle (CLAUDE.md: don't bundle them). Which AI processing
 * needs separate consent is still an [ATTORNEY] question (Legal Workplan §2.2);
 * `ai_features` exists so the product can record it either way.
 */
export const consentPurposes = [
  "vpc",
  "ai_features",
  "narration",
  "voice_input",
  "gallery",
  "co_authors",
  "share_links",
  "analytics",
] as const;

export const consentActions = ["granted", "revoked"] as const;

/**
 * VPC methods from Legal Workplan §2.2. The method is chosen with counsel
 * (SS-54). `local_test` is the stand-in verifier for local development, the
 * E2E tests (SS-61) and staging (SS-215): it proves nothing, and the app
 * offers it nowhere else (apps/web/lib/consent/verifiers.ts).
 */
export const consentMethods = [
  "card_check",
  "id_check",
  "knowledge_based",
  "text_plus",
  "consent_vendor",
  "local_test",
] as const;

/**
 * A family's scheduled child-data deletion after a consent withdrawal
 * (SS-66): waiting out the 30 days, cancelled by a new consent, or done.
 */
export const withdrawalDeletionStatuses = ["scheduled", "cancelled", "completed"] as const;

/**
 * A parent's request to delete the whole account (SS-165): `pending` until it
 * has run (at once, or once a legal hold ends), then `completed`.
 */
export const accountDeletionStatuses = ["pending", "completed"] as const;

/** Email providers that keep a contact per recipient, whose contacts we delete (SS-180). */
export const emailContactProviders = ["plunk"] as const;

/**
 * What a retention warning is about (SS-115): a draft nobody has edited for
 * 11 months, or a family with no grown-up sign-in for 22 or 23 months.
 */
export const retentionWarningKinds = ["untouched_draft", "inactive_account"] as const;

/** Which warning: the draft's one, or the inactive account's 60- and 30-day ones. */
export const retentionWarningStages = ["draft_11_months", "account_60_days", "account_30_days"] as const;

export const actorTypes = ["parent", "child", "staff", "system"] as const;

/**
 * What a grown-up PIN check attempt was (SS-65), for its rate limit: a PIN
 * entered at the approval gate or to leave kid mode, or the account password
 * entered to set or change the PIN.
 */
export const grownUpAttemptKinds = ["pin", "password"] as const;

/**
 * Whose AI rate-limit window a row counts (SS-34): the family's (every call
 * on its books) or one child's (that child's own calls).
 */
export const aiQuotaScopes = ["family", "child"] as const;

/**
 * The AI helpers (SS-82): the same closed list as `aiFeatures` in packages/ai
 * (a test in apps/web keeps the two in step). A moderation flag on AI output
 * names one of these. A new AI feature needs a migration that widens the
 * CHECKs.
 */
export const aiHelperFeatures = ["story_coach", "word_helper", "read_aloud", "magic_polish", "parent_writing_help", "page_ideas", "page_draft", "storylines", "story_draft", "page_picture"] as const;

/**
 * What a per-book AI-use log row can name (SS-82): the AI helpers, and voice
 * typing (SS-72), which calls a speech model but isn't an AI helper (user
 * decision 2026-12-19, option 2a: no AI level, no `ai-helpers` kill switch,
 * not in the AI client). It never counts towards the AI credit: it writes
 * the child's own words. And `word_helper_accepted` (SS-78): the child tapped
 * "Use" on a word helper suggestion. Not a model call: the call that made
 * the suggestion is its own `word_helper` row, which is what counts towards
 * the credit. And `draft_kept` (SS-240): the author put words AI drafted on
 * the page. Not a model call either: it is what makes the credit say "some
 * words drafted by AI" (`creditedAiUse` in access/aiVersions.ts).
 */
export const aiUseFeatures = [...aiHelperFeatures, "voice_to_text", "word_helper_accepted", "draft_kept"] as const;

/**
 * The AI helpers that can turn on the honest "polished with AI helpers"
 * credit (SS-86; product plan §1). The one place to change it. Read-aloud is
 * left out: it never changes the book's words or pictures and carries its own
 * "Computer voice" label. Product decision, 2026-12-14 (coordinator, interim).
 * Story Coach and the word helper count from the AI-use log. Magic Polish
 * (an `aiVersionFeatures` feature) counts only while one of its versions is
 * the page's picture, so "Keep my drawing" gives the credit back to the child
 * (SS-172, user decision 2026-12-14; `getBookAiState`).
 * Parent-mode writing help (SS-80) counts from the AI-use log like Story
 * Coach: its suggestions shape the parent's words, so the honest credit
 * says AI helped (Legal Workplan §2.4, "made by" claims).
 * Page ideas (SS-234) count from the AI-use log for the same reason: they
 * suggest what happens on the pages.
 * Page drafts (SS-235) count from the AI-use log too. The credit keeps the
 * same words, "polished with AI helpers", for drafted text (owner decision,
 * 2026-12-24; attorney review open). So do story drafts (SS-238).
 * Storylines (SS-239) count from the AI-use log like page ideas: they
 * suggest what happens in the story.
 * Page pictures (SS-237) count like Magic Polish, only while one is the page's
 * picture, and then the credit says an AI helper made the picture.
 */
export const aiCreditFeatures = ["story_coach", "word_helper", "magic_polish", "parent_writing_help", "page_ideas", "page_draft", "storylines", "story_draft", "page_picture"] as const satisfies readonly (typeof aiUseFeatures)[number][];

/**
 * What an AI version replaces on its page (SS-86). Only the picture today:
 * Magic Polish (SS-83). Story Coach only asks and the word helper changes a
 * word only when the child taps it, so neither makes a version.
 */
export const aiVersionSlots = ["drawing"] as const;

/** The AI features that make AI versions (SS-86). Page pictures (SS-237) fill the same slot: a page shows one picture. */
export const aiVersionFeatures = ["magic_polish", "page_picture"] as const;

/**
 * How far Magic Polish may move from the child's drawing (SS-83; the style
 * slider, SS-85, sets it): from "close" (the "My drawing" end, the default)
 * to "storybook". Each maps to fixed wording in packages/ai
 * (`magicPolishStyles`, which must list the same values).
 */
export const magicPolishStyles = ["close", "balanced", "storybook"] as const;

/** Where a Magic Polish request is (SS-83): waiting in the ai-jobs queue, being run, finished, or given up. */
export const magicPolishRequestStatuses = ["queued", "running", "done", "failed"] as const;

/** Who made the AI call a log row records (SS-82): a parent (helping, or in parent mode) or a child in kid mode. */
export const aiUseActorTypes = ["parent", "child"] as const;

/**
 * Why a family is on legal hold (SS-167). The same closed list as
 * `legalHoldReasonCodes` in packages/policy (a test keeps them in step); each
 * code's default and minimum expiry are there. Staff pick a code, never type
 * a reason.
 */
export const legalHoldReasonCodes = ["ncmec_report", "law_enforcement_request", "abuse_investigation", "litigation"] as const;

/**
 * Why a hold ended (SS-167): staff ended it (set in error, the matter
 * closed, the authority released it) or it expired, which only the retention
 * sweep records.
 */
export const legalHoldClearReasons = ["set_in_error", "matter_closed", "released_by_authority", "expired"] as const;

/** What happened to a hold, for its audit trail (SS-167). */
export const legalHoldEventKinds = ["set", "extended", "cleared", "expired"] as const;

/** Who changed a hold (SS-167): staff, or the retention job when it expired. */
export const legalHoldActorTypes = ["staff", "system"] as const;

/**
 * Staff roles (SS-171). Only `admin` today: `currentStaff()` builds an
 * AdminActor from a staff session with this role, and from nothing else.
 */
export const staffRoles = ["admin"] as const;

/**
 * What a staff sign-in audit event records (SS-171). Sign-in and sign-out,
 * each failed step, a lockout, and every account change the operator CLI or
 * enrollment makes. Kinds, handles and times only.
 */
export const staffAuthEventKinds = [
  "sign_in",
  "sign_out",
  "password_failed",
  "second_factor_failed",
  "locked_out",
  "account_created",
  "enrollment_reissued",
  "enrolled",
  "disabled",
  "removed",
  "expired_removed",
] as const;

/** How a staff sign-in passed its second factor (SS-171). */
export const staffSecondFactorMethods = ["totp", "recovery_code"] as const;

/**
 * What a grown-up's suggestion on a page is (SS-90): new words for the page
 * the child can take, or a note (with an optional sticker) the child reads.
 */
export const suggestionKinds = ["words", "note"] as const;

/** The stickers a grown-up can put on a note (SS-90). Preset keys only. */
export const suggestionStickers = ["star", "heart", "lightbulb", "question", "thumbs_up"] as const;

/** What the next person does on their turn (SS-89): write the words, draw the picture, or either. */
export const turnTasks = ["write", "draw", "any"] as const;

/**
 * Why a page version was saved (SS-76): a meaningful edit (the page as it was
 * before an editing session, or before a big deletion), right before an AI
 * change to the page (an AI version put in the book), or right before a
 * restore, so going back can be undone too.
 */
export const pageVersionReasons = ["edit", "before_ai", "before_restore"] as const;

/**
 * How a staff view (SS-190, the god view) ended: the staff member pressed
 * Exit, started another view, or their staff session ended first (signed
 * out, expired, or the account was disabled), found when the view was next
 * used or by the nightly sweep.
 */
export const staffViewEndReasons = ["exit", "replaced", "staff_session_ended"] as const;

/**
 * What kind of device opened a share link (SS-105). Coarse on purpose, worked
 * out from the request and never the user agent itself. `automated` is a
 * bot or a chat app fetching a link preview.
 */
export const shareViewDevices = ["phone", "tablet", "desktop", "automated", "other"] as const;

/** The browser family that opened a share link (SS-105): never a version. */
export const shareViewBrowsers = ["chrome", "safari", "firefox", "edge", "samsung", "other"] as const;
