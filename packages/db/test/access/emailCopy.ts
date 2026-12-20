import { expect } from "vitest";

// Word checks on email copy (SS-196). An email's text and HTML carry link
// tokens: random base64url, so a token can spell "kid" or "son" in any letter
// case and a word check on the whole body fails at random. These helpers put a
// fixed placeholder where each token was, then check everything else: the copy,
// the link paths and the HTML around them. The word list itself is unchanged.

/** The words a parent email must never contain: nothing about a child. */
export const childWords = /child|kid|son|daughter|nickname/i;

/** The placeholder that stands in for a token. It must not match `childWords`. */
export const tokenPlaceholder = "TOKEN";

/** A `token=` query value in a text or HTML body, up to the end of the URL. */
const tokenValue = /([?&]token=)[^\s"'<>&]+/g;

/** The body with every link token replaced by the placeholder. */
export function withoutTokens(body: string): string {
  return body.replace(tokenValue, `$1${tokenPlaceholder}`);
}

/** Fails if the copy (the body less its tokens) names anything about a child. */
export function expectNoChildWords(body: string): void {
  expect(withoutTokens(body)).not.toMatch(childWords);
}
