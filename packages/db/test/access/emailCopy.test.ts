import { describe, expect, it } from "vitest";
import { childWords, expectNoChildWords, tokenPlaceholder, withoutTokens } from "./emailCopy";

// The helper behind the "nothing about a child" email checks (SS-196): a random
// token must never trip it, and a forbidden word anywhere else must.

const entryId = "a6ccd2b8-46d1-4378-969e-c5030f405551";
// Synthetic tokens that spell a forbidden word, as a random one can.
const kidToken = `${entryId}.abcKiDdefghijklmnopqrstuvwxyz0123456789_-ABCD`;
const sonToken = `${entryId}.SoNabcdefghijklmnopqrstuvwxyz0123456789_-ABC`;

const text = (confirm: string, leave: string) =>
  `Confirm your email address to join the waitlist:\nhttps://app.example.test/waitlist/confirm?token=${confirm}\n\nTo leave the waitlist:\nhttps://app.example.test/waitlist/leave?token=${leave}`;
const html = (confirm: string, leave: string) =>
  `<p><a href="https://app.example.test/waitlist/confirm?token=${confirm}">Confirm my email</a></p>\n<p>To leave: <a href="https://app.example.test/waitlist/leave?token=${leave}">leave the waitlist</a>.</p>`;

describe("expectNoChildWords", () => {
  it("the placeholder itself can't match the word list", () => {
    expect(tokenPlaceholder).not.toMatch(childWords);
  });

  it("replaces every token, in text and HTML, and keeps the rest of the URL", () => {
    for (const body of [text(kidToken, sonToken), html(kidToken, sonToken)]) {
      const copy = withoutTokens(body);
      expect(copy).not.toContain(kidToken);
      expect(copy).not.toContain(sonToken);
      expect(copy).toContain(`/waitlist/confirm?token=${tokenPlaceholder}`);
      expect(copy).toContain(`/waitlist/leave?token=${tokenPlaceholder}`);
    }
    // The HTML around a token is kept: the closing quote and the link text.
    expect(withoutTokens(html(kidToken, sonToken))).toContain(`token=${tokenPlaceholder}">Confirm my email</a>`);
  });

  it("ignores a token that spells a forbidden word", () => {
    // Without the placeholder, these bodies would fail the old whole-body check.
    expect(text(kidToken, sonToken)).toMatch(childWords);
    expect(() => expectNoChildWords(text(kidToken, sonToken))).not.toThrow();
    expect(() => expectNoChildWords(html(kidToken, sonToken))).not.toThrow();
  });

  it("still fails when the copy gains a forbidden word, wherever it is", () => {
    const clean = text(kidToken, sonToken);
    for (const word of ["child", "Kid", "SON", "daughter", "nickname"]) {
      expect(() => expectNoChildWords(clean.replace("join the waitlist", `join the waitlist with your ${word}`))).toThrow();
      expect(() => expectNoChildWords(html(kidToken, sonToken).replace("Confirm my email", `Confirm for your ${word}`))).toThrow();
    }
    // In the URL outside the token: the path, or another query parameter after it.
    expect(() => expectNoChildWords(clean.replace("/waitlist/leave", "/kids/leave"))).toThrow();
    expect(() => expectNoChildWords(clean.replace(`token=${sonToken}`, `token=${sonToken}&nickname=Pip`))).toThrow();
    expect(() => expectNoChildWords(html(kidToken, sonToken).replace(`token=${kidToken}"`, `token=${kidToken}" title="your child"`))).toThrow();
  });
});
