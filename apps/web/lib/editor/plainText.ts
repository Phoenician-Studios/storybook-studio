import type { JSONContent } from "@tiptap/react";

/**
 * The page's words as plain text, one line per paragraph, for saving and for
 * the story-text filter (SS-106). Marks and formatting are dropped; the
 * characters the child typed are kept exactly.
 */
export function plainText(content: JSONContent): string {
  if (typeof content.text === "string") return content.text;
  if (content.type === "hardBreak") return "\n";
  const children = (content.content ?? []).map(plainText);
  return content.type === "doc" ? children.join("\n") : children.join("");
}

/** Saved words back into the editor: one paragraph per line, characters unchanged. */
export function textToContent(text: string): JSONContent {
  return {
    type: "doc",
    content: text.split("\n").map((line) => (line === "" ? { type: "paragraph" } : { type: "paragraph", content: [{ type: "text", text: line }] })),
  };
}
