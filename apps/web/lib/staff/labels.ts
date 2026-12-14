import type { FlagDecision } from "@storybook-studio/db/access";

// Words for the staff review queue (SS-110). Staff-facing only: never shown
// to a family, which sees only the generic "being checked" message.

export const sourceLabels: Record<string, string> = {
  text_filter: "Story-text filter",
  image_moderation: "Image moderation",
  ai_output: "AI output (dropped)",
  user_report: "Report",
  staff: "Staff",
};

export const categoryLabels: Record<string, string> = {
  personal_info: "Personal information",
  profanity: "Profanity",
  unsafe_image: "Unsafe image",
  fan_art: "Fan art",
  abuse_disclosure: "Possible abuse disclosure",
  other: "Other",
  sexual_content: "Sexual content",
  violence: "Violence",
  self_harm: "Self-harm",
  hate: "Hate",
  dangerous_activity: "Dangerous activity",
  grooming: "Grooming",
};

export const fieldLabels: Record<string, string> = {
  page_text: "Page text",
  book_title: "Book title",
  cover_title: "Cover title",
  back_blurb: "Back-cover blurb",
  dedication: "Dedication",
  suggestion: "Suggestion",
};

export const holdLabels: Record<string, string> = {
  needs_review: "Needs review (a flag expired unresolved)",
  blocked: "Blocked by a reviewer",
};

export const decisionLabels: Record<FlagDecision, string> = {
  approve: "Approve",
  block: "Block",
  request_change: "Request a change",
  escalate: "Escalate",
};

export const openDecisionLabels: Record<string, string> = {
  change_requested: "Change requested",
  escalated: "Escalated",
};

export const reasonLabels: Record<string, string> = {
  no_issue_found: "No issue found",
  fiction_in_context: "Fiction, fine in context",
  personal_info_removed: "Personal information taken out",
  acceptable_language: "Language is fine for the book",
  print_ok: "Print file is fine",
  personal_info_present: "Personal information still present",
  unsafe_content: "Unsafe content",
  third_party_ip: "Someone else’s characters or art",
  print_defect: "Print defect",
  policy_other: "Other policy reason",
  remove_personal_info: "Take out personal information",
  change_language: "Change the language",
  replace_third_party_ip: "Replace someone else’s characters or art",
  fix_print_issue: "Fix a print issue",
  possible_abuse_disclosure: "Possible abuse disclosure",
  possible_exploitation: "Possible exploitation",
  legal_question: "Legal question",
  second_opinion: "Second opinion",
};

export const refusalLabels: Record<string, string> = {
  not_open: "That item was already decided. Refresh the queue.",
  not_held: "That book is no longer held.",
  second_reviewer_required: "A second reviewer must close this one. Escalate it, or ask someone else to decide.",
  not_for_this_category: "Child-safety flags are never sent back to the family. Escalate or block instead.",
  already_escalated: "That item is already escalated.",
  content_changed: "The words changed since you looked. Show the text again before approving.",
  invalid: "Pick a decision and a reason.",
  failed: "That didn’t work. Please try again.",
};

export const when = (value: Date | null) => (value === null ? "unknown" : value.toISOString().slice(0, 16).replace("T", " ") + " UTC");
