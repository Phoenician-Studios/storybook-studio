// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/editor/suggestionActions", () => ({ createSuggestionAction: vi.fn(), decideSuggestionAction: vi.fn() }));
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: vi.fn(), replacePageWords: vi.fn(), lockPageWords: () => () => undefined }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn() }) }));

const { PageSuggestions } = await import("./PageSuggestions");

const words = { id: "sug-1", kind: "words", sticker: null, text: "The dragon flew home.", fromFamily: false, createdAt: new Date(0) } as const;
const note = { id: "sug-2", kind: "note", sticker: "heart", text: "I love this!", fromFamily: true, createdAt: new Date(0) } as const;
const base = { bookId: "book-a", pageId: "page-1", number: 2 };

afterEach(() => cleanup());

describe("PageSuggestions (SS-90)", () => {
  it("shows the child each suggestion with big use / no-thanks buttons, and who it's from without naming anyone", () => {
    render(<PageSuggestions {...base} suggestions={[words, note]} canSuggest={false} canDecide canTakeWords />);
    expect(screen.getByText("The dragon flew home.")).toBeTruthy();
    expect(screen.getByText(/An invited grown-up suggests these words/)).toBeTruthy();
    expect(screen.getByText(/A grown-up in your family says/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Heart" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use these words" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "No thanks" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Got it" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Leave suggestion" })).toBeNull();
  });

  it("someone who can't decide (a sibling) sees suggestions but no buttons to use them", () => {
    render(<PageSuggestions {...base} suggestions={[words]} canSuggest={false} canDecide={false} canTakeWords={false} />);
    expect(screen.getByText("The dragon flew home.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Use these words" })).toBeNull();
  });

  it("a child who only draws this book can dismiss new words but not use them (SS-87 roles)", () => {
    render(<PageSuggestions {...base} suggestions={[words]} canSuggest={false} canDecide canTakeWords={false} />);
    expect(screen.queryByRole("button", { name: "Use these words" })).toBeNull();
    expect(screen.getByRole("button", { name: "No thanks" })).toBeTruthy();
  });

  it("grown-ups get the form to leave one, and a refused suggestion says so without saying why", () => {
    render(<PageSuggestions {...base} suggestions={[]} canSuggest canDecide canTakeWords outcome="not_sent" />);
    expect(screen.getByRole("button", { name: "Leave suggestion" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("couldn’t be sent");
  });

  it("shows nothing when there's nothing to show or do", () => {
    const { container } = render(<PageSuggestions {...base} suggestions={[]} canSuggest={false} canDecide canTakeWords />);
    expect(container.textContent).toBe("");
  });
});
