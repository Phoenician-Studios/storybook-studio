// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/books/turnActions", () => ({ passTurnAction: vi.fn() }));

const { TurnPanel, turnSentence } = await import("./TurnPanel");

const kid = { kind: "child", childProfileId: "child-a" } as const;
const grownUp = { kind: "parent", parentUserId: "parent-a" } as const;
const candidates = [
  { person: kid, name: "Kid Synth", does: "draw" as const, isMe: false },
  { person: grownUp, name: "Testdad", does: "both" as const, isMe: true },
];
const base = { bookId: "book-a", number: 3, pageCount: 12, candidates, canPass: true };

afterEach(() => cleanup());

describe("TurnPanel (SS-89)", () => {
  it("shows a big 'Your turn!' when it's the person's turn, with what to do and where", () => {
    render(<TurnPanel {...base} turn={{ bookId: "book-a", next: grownUp, pageNumber: 6, task: "write", passedAt: new Date(0), isMine: true }} />);
    expect(screen.getByTestId("your-turn").textContent).toContain("Your turn!");
    expect(screen.getByTestId("your-turn").textContent).toContain("Now you write the words on page 6.");
  });

  it("names whose turn it is otherwise", () => {
    render(<TurnPanel {...base} turn={{ bookId: "book-a", next: kid, pageNumber: null, task: "draw", passedAt: new Date(0), isMine: false }} />);
    expect(screen.getByTestId("their-turn").textContent).toBe("It’s Kid Synth’s turn to draw the picture anywhere in the book.");
    expect(screen.queryByTestId("your-turn")).toBeNull();
  });

  it("lets anyone working on the book pass the turn to someone else, defaulting to this page; never to themselves", () => {
    render(<TurnPanel {...base} turn={null} />);
    expect(screen.getByText("Pass the turn", { selector: "summary" })).toBeTruthy();
    // Each person says what they do, so a turn they can't take is easy to avoid.
    expect(screen.getByLabelText(/Kid Synth/).closest("label")?.textContent).toContain("draws");
    expect(screen.queryByLabelText("Testdad")).toBeNull();
    expect((screen.getByLabelText("Which page?") as HTMLSelectElement).value).toBe("3");
    expect(screen.getAllByRole("option")).toHaveLength(13);
    expect(screen.getByText(/never to a child/)).toBeTruthy();
  });

  it("explains a refused pass", () => {
    render(<TurnPanel {...base} turn={null} outcome="cant" />);
    expect(screen.getByRole("status").textContent).toContain("They can’t do that part there");
  });

  it("hides the form from someone who can't pass the turn, and shows nothing with nothing to show", () => {
    const { container } = render(<TurnPanel {...base} canPass={false} turn={null} />);
    expect(container.textContent).toBe("");
  });

  it("words each task and place", () => {
    expect(turnSentence({ task: "any", pageNumber: 2 }, "mine")).toBe("keep going on page 2");
    expect(turnSentence({ task: "draw", pageNumber: null }, "theirs")).toBe("draw the picture anywhere in the book");
  });
});
