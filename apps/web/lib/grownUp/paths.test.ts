import { describe, expect, it } from "vitest";
import { bookPreviewPathFor, bookDeletePathFor, bookSharePathFor, childDetailsPathFor, isGatedPath, safeNext, withQueryParam } from "./paths";

// Where the grown-up PIN screens may send the parent back to (SS-65), with a
// book's print checks added (SS-173). Never a URL from outside the app.

describe("gated paths", () => {
  it("accepts the fixed paths and a book's print checks", () => {
    expect(isGatedPath("/settings/privacy")).toBe(true);
    expect(isGatedPath("/books/book-a/preview")).toBe(true);
    expect(bookPreviewPathFor("3f1c2b9e-0000-4000-8000-000000000001")).toBe("/books/3f1c2b9e-0000-4000-8000-000000000001/preview");
  });

  it("keeps which section of the children page to open (SS-225), and nothing else", () => {
    expect(isGatedPath("/family/children?open=add")).toBe(true);
    for (const bad of ["/family/children?open=x", "/family/children?open=add&x=1", "/family?open=add"]) expect(isGatedPath(bad), bad).toBe(false);
    expect(withQueryParam("/family/children?open=add", "pinError", "locked")).toBe("/family/children?open=add&pinError=locked");
  });

  it("keeps a print format (SS-95) on a book's print checks, and nothing else", () => {
    expect(isGatedPath("/books/book-a/preview?trim=softcover_8x8")).toBe(true);
    expect(isGatedPath("/books/book-a/preview?trim=hardcover_8_5x8_5")).toBe(true);
    expect(bookPreviewPathFor("book-a", "softcover_8x8")).toBe("/books/book-a/preview?trim=softcover_8x8");
    expect(bookPreviewPathFor("book-a", "poster")).toBe("/books/book-a/preview");
    for (const bad of ["/books/a/preview?trim=poster", "/books/a/preview?trim=softcover_8x8&x=1", "/books/a/preview?trim=softcover_8x8#x", "/family?trim=softcover_8x8"]) {
      expect(isGatedPath(bad), bad).toBe(false);
    }
    expect(withQueryParam("/books/a/preview", "kept", "1")).toBe("/books/a/preview?kept=1");
    expect(withQueryParam("/books/a/preview?trim=softcover_8x8", "pinError", "wrong pin")).toBe("/books/a/preview?trim=softcover_8x8&pinError=wrong%20pin");
  });

  it("keeps the Original art choice (SS-131) on a book's print checks, after the format, and nothing else", () => {
    expect(bookPreviewPathFor("book-a", undefined, "1")).toBe("/books/book-a/preview?art=1");
    expect(bookPreviewPathFor("book-a", "softcover_8x8", "0")).toBe("/books/book-a/preview?trim=softcover_8x8&art=0");
    expect(bookPreviewPathFor("book-a", "poster", "yes")).toBe("/books/book-a/preview");
    expect(bookPreviewPathFor("book-a", "softcover_8x8", ["1"])).toBe("/books/book-a/preview?trim=softcover_8x8");
    expect(isGatedPath("/books/book-a/preview?art=1")).toBe(true);
    expect(isGatedPath("/books/book-a/preview?trim=softcover_8x8&art=0")).toBe(true);
    for (const bad of ["/books/a/preview?art=2", "/books/a/preview?art=1&trim=softcover_8x8", "/books/a/preview?art=1&x=1", "/books/a/preview?trim=softcover_8x8&art=", "/family?art=1"]) {
      expect(isGatedPath(bad), bad).toBe(false);
    }
  });

  it("accepts a child's details page (SS-232), and nothing after it", () => {
    expect(childDetailsPathFor("child-a")).toBe("/family/children/child-a");
    expect(isGatedPath("/family/children/child-a")).toBe(true);
    expect(childDetailsPathFor("a/../../x")).toBeNull();
    for (const bad of ["/family/children/a?x=1", "/family/children/a/b", "/family/children/"]) expect(isGatedPath(bad), bad).toBe(false);
  });

  it("accepts the page that deletes a book (SS-230), and nothing after it", () => {
    expect(bookDeletePathFor("book-a")).toBe("/books/book-a/delete");
    expect(isGatedPath("/books/book-a/delete")).toBe(true);
    expect(bookDeletePathFor("a/../../x")).toBeNull();
    for (const bad of ["/books/a/delete?x=1", "/books/a/delete/", "/books//delete"]) expect(isGatedPath(bad), bad).toBe(false);
  });

  it("accepts a book's share links (SS-103), and nothing after them", () => {
    expect(bookSharePathFor("book-a")).toBe("/books/book-a/share");
    expect(isGatedPath("/books/book-a/share")).toBe(true);
    expect(bookSharePathFor("../x")).toBeNull();
    for (const bad of ["/books/a/share?x=1", "/books/a/share/", "/share/a", "/books//share"]) expect(isGatedPath(bad), bad).toBe(false);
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
