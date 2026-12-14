import { expect } from "vitest";

// "No content" checks for flags, logs, audit rows and views (SS-175). Matching a
// needle against a whole serialised row also matches random UUIDs and
// millisecond timestamps, so digits from a synthetic phone number or PIN
// ("555", "2468") fail at random. These checks look at every value that could
// hold text, and skip only values that can't: random UUIDs, numbers and dates.

const randomUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every string in `value` (a row, a view or a list of them) that could hold text, with its path. */
export function textValues(value: unknown, path = "$"): { readonly path: string; readonly text: string }[] {
  if (typeof value === "string") return randomUuid.test(value) ? [] : [{ path, text: value }];
  if (value === null || typeof value !== "object" || value instanceof Date) return [];
  if (Array.isArray(value)) return value.flatMap((v, i) => textValues(v, `${path}[${i}]`));
  return Object.entries(value).flatMap(([k, v]) => textValues(v, `${path}.${k}`));
}

/** Fails if any text-bearing value in `value` contains any of `needles`. */
export function expectNoText(value: unknown, needles: readonly string[]): void {
  for (const { path, text } of textValues(value)) {
    for (const needle of needles) expect(text, path).not.toContain(needle);
  }
}
