import { describe, expect, it } from "vitest";
import { bookPreviewPathFor, isGatedPath, safeNext } from "./paths";

// Where the grown-up PIN screens may send the parent back to (SS-65), with a
// book's print checks added (SS-173). Never a URL from outside the app.

describe("gated paths", () => {
  it("accepts the fixed paths and a book's print checks", () => {
    expect(isGatedPath("/settings/privacy")).toBe(true);
    expect(isGatedPath("/books/book-a/preview")).toBe(true);
    expect(bookPreviewPathFor("3f1c2b9e-0000-4000-8000-000000000001")).toBe("/books/3f1c2b9e-0000-4000-8000-000000000001/preview");
  });

  it("refuses anything else, so `next` can't be an open redirect", () => {
    for (const bad of ["https://evil.example.test", "//evil.example.test", "/books/../admin/preview", "/books/a/b/preview", "/books//preview", "/books/a/preview?x=1", "/books/a/preview/"]) {
      expect(isGatedPath(bad), bad).toBe(false);
      expect(safeNext(bad), bad).toBe("/family");
    }
    expect(bookPreviewPathFor("../x")).toBeNull();
    expect(bookPreviewPathFor("a".repeat(65))).toBeNull();
  });
});
