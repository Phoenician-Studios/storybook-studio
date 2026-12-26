// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { loadTestSpeller } from "@/lib/editor/test-speller";
import { appendPageWords, flushPendingSaves, lockPageWords, pageWordsFit, replacePageWords, setPageWords, swapPageWord } from "@/lib/editor/pendingSaves";
import { PageDraftPanel } from "./PageDraftPanel";
import { PageEditor } from "./PageEditor";
import { editorAttributes } from "./PageTextBox";

// Synthetic story text only (CLAUDE.md: no real children's words).
const speller = loadTestSpeller();

beforeAll(() => {
  // ProseMirror asks for layout rectangles that jsdom doesn't compute.
  const rect = { x: 0, y: 0, width: 0, height: 0, top: 0, left: 0, right: 0, bottom: 0, toJSON: () => ({}) };
  Range.prototype.getBoundingClientRect = () => rect as DOMRect;
  Range.prototype.getClientRects = () => ({ length: 0, item: () => null, [Symbol.iterator]: [][Symbol.iterator] }) as unknown as DOMRectList;
  document.elementFromPoint = () => null;
});

afterEach(cleanup);

async function textbox(): Promise<HTMLElement> {
  return screen.findByRole("textbox", { name: "Words for this page" });
}

async function editorOf(): Promise<Editor> {
  const el = (await textbox()) as HTMLElement & { editor?: Editor };
  if (!el.editor) throw new Error("TipTap editor not attached to its element");
  return el.editor;
}

function layoutButton(name: string): HTMLElement {
  return screen.getByRole("button", { name });
}

describe("browser text help is off", () => {
  it("turns off browser spellcheck, autocorrect, autocapitalize and Grammarly", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const el = await textbox();
    for (const [name, value] of Object.entries(editorAttributes)) {
      expect(el.getAttribute(name)).toBe(value);
    }
  });
});

describe("contributor roles (SS-87)", () => {
  it("locks the words for a child who only draws, and says why", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} canWrite={false} />);
    await waitFor(() => expect(document.querySelector("[contenteditable]")?.getAttribute("contenteditable")).toBe("false"));
    expect(screen.getByText("You’re drawing this book. Someone else writes the words.")).toBeTruthy();
  });

  it("offers no spelling changes in words the child can't change", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} canWrite={false} initialText="The dragn flew" />);
    await waitFor(() => expect(document.querySelector("[contenteditable]")?.textContent).toContain("dragn"));
    // The word is still underlined, but tapping it offers nothing to change.
    const flagged = await waitFor(() => {
      const el = document.querySelector('[data-word="dragn"]');
      if (!el) throw new Error("not flagged yet");
      return el;
    });
    expect(screen.queryByRole("button", { name: /Spelling hints/ })).toBeNull();
    fireEvent.click(flagged);
    expect(screen.queryByRole("button", { name: /dragon/i })).toBeNull();
    expect(document.querySelector("[contenteditable]")?.textContent).toContain("dragn");
  });

  it("locks the drawing tools for a child who only writes", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} canDraw={false} />);
    const el = await textbox();
    expect(el.getAttribute("contenteditable")).toBe("true");
    expect(screen.getByText("You’re writing this book. Someone else draws the pictures.")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Undo drawing" }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("gentle spellcheck", () => {
  it("underlines a misspelled word and never changes it on its own", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip peeked out. My freind was there.");

    await waitFor(() => expect(document.querySelector('.gentle-misspelled[data-word="freind"]')).not.toBeNull(), {
      timeout: 3000,
    });
    expect(editor.getText()).toBe("Pip peeked out. My freind was there.");

    // Opening the hint changes nothing either.
    fireEvent.click(await screen.findByRole("button", { name: "Spelling hints (1)" }));
    const dialog = await screen.findByRole("dialog", { name: "Spelling hint for freind" });
    expect(within(dialog).getByText("friend")).toBeTruthy();
    expect(editor.getText()).toBe("Pip peeked out. My freind was there.");
  });

  it("changes the word only when the child taps the suggestion", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("My freind was there.");
    fireEvent.click(await screen.findByRole("button", { name: "Spelling hints (1)" }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Use “friend”" }));

    expect(editor.getText()).toBe("My friend was there.");
    await waitFor(() => expect(document.querySelector(".gentle-misspelled")).toBeNull(), { timeout: 3000 });
  });

  it("offers several spellings as choices when it isn't sure", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("A litle owl.");
    fireEvent.click(await screen.findByRole("button", { name: "Spelling hints (1)" }, { timeout: 3000 }));
    const dialog = await screen.findByRole("dialog", { name: "Spelling hint for litle" });
    const choices = within(dialog).getAllByRole("button", { name: /^Use / });
    expect(choices.length).toBeGreaterThan(1);
    expect(choices.length).toBeLessThanOrEqual(3);
    expect(choices[0]?.textContent).toBe("Use “little”");
    expect(editor.getText()).toBe("A litle owl.");
  });

  it("closes a hint when the text changes, so a stale hint can't edit the wrong place", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip peeked out. My freind was there.");
    fireEvent.click(await screen.findByRole("button", { name: "Spelling hints (1)" }, { timeout: 3000 }));
    await screen.findByRole("dialog", { name: "Spelling hint for freind" });

    editor.commands.deleteRange({ from: 1, to: 30 });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(editor.getText()).toBe(" there.");
  });

  it("keeps the child's word when they choose Keep mine", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("A zibble lived here.");
    fireEvent.click(await screen.findByRole("button", { name: "Spelling hints (1)" }, { timeout: 3000 }));
    fireEvent.click(await screen.findByRole("button", { name: "Keep mine" }));

    expect(editor.getText()).toBe("A zibble lived here.");
    expect(document.querySelector(".gentle-misspelled")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("layouts", () => {
  it("lets the child pick each of the four layouts", async () => {
    render(<PageEditor trim="softcover_8x8" speller={speller} />);
    await textbox();
    const names = ["Picture on top, words below", "Full picture", "Words only", "Two-page spread"];
    for (const name of names) {
      fireEvent.click(layoutButton(name));
      expect(layoutButton(name).getAttribute("aria-pressed")).toBe("true");
      for (const other of names.filter((n) => n !== name)) {
        expect(layoutButton(other).getAttribute("aria-pressed")).toBe("false");
      }
    }
  });

  it("shows a text box only on layouts with words, and keeps the words across layouts", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    (await editorOf()).commands.insertContent("Pip peeked out.");

    fireEvent.click(layoutButton("Full picture"));
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/Your words are kept/)).toBeTruthy();

    fireEvent.click(layoutButton("Two-page spread"));
    expect(screen.queryByRole("textbox")).toBeNull();

    fireEvent.click(layoutButton("Words only"));
    expect((await editorOf()).getText()).toBe("Pip peeked out.");
  });
});

describe("text stays inside the safe area", () => {
  function pretendBoxHolds(maxChars: number) {
    // jsdom has no layout: the box is 100 px tall, and text past maxChars is taller.
    const frame = screen.getByTestId("page-text-box");
    const measure = screen.getByTestId("page-text-measure");
    Object.defineProperty(frame, "clientHeight", { configurable: true, get: () => 100 });
    Object.defineProperty(measure, "scrollHeight", {
      configurable: true,
      get: () => ((measure.textContent ?? "").length > maxChars ? 200 : 100),
    });
  }

  /**
   * Holds animation frames until the test runs them, so the editor's re-measure
   * runs exactly when the test says (SS-183), not whenever jsdom's timer fires.
   */
  function holdAnimationFrames(): { run: () => void } {
    let next = 1;
    const queued = new Map<number, FrameRequestCallback>();
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      const id = next++;
      queued.set(id, callback);
      return id;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation((id) => {
      queued.delete(id);
    });
    return {
      run: () =>
        act(() => {
          const callbacks = [...queued.values()];
          queued.clear();
          for (const callback of callbacks) callback(performance.now());
        }),
    };
  }

  const FULL_NOTICE = /This page is full/;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses an edit that would overflow, keeping the text and cursor as they were", async () => {
    holdAnimationFrames();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    pretendBoxHolds(20);

    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });
    const cursor = editor.state.selection.from;
    act(() => {
      editor.commands.insertContent(" The night was dark.");
    });

    expect(editor.getText()).toBe("Pip peeked out.");
    expect(editor.state.selection.from).toBe(cursor);
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();
    // The notice is in a live region, so screen readers announce it.
    expect(screen.getByText(FULL_NOTICE).getAttribute("aria-live")).toBe("polite");
  });

  it("refuses dictated words (SS-72) that wouldn't fit the text box, as it refuses typing (Codex, PR #92)", async () => {
    holdAnimationFrames();
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });
    let taken = true;
    act(() => {
      taken = appendPageWords("page-1", "The night was dark.");
    });
    expect(taken).toBe(false);
    expect(editor.getText()).toBe("Pip peeked out.");
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();
    // Words that fit go in after the page's words.
    act(() => {
      taken = appendPageWords("page-1", "Hi.");
    });
    expect(taken).toBe(true);
    expect(editor.getText()).toBe("Pip peeked out. Hi.");
  });

  it("says whether a draft would fit, after the words or in place of them, without changing anything (SS-240)", async () => {
    holdAnimationFrames();
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });
    const fits = (words: string, replace: boolean) => {
      let answer: boolean | undefined;
      act(() => {
        answer = pageWordsFit("page-1", words, replace);
      });
      return answer;
    };
    expect(fits("Hi.", false)).toBe(true);
    expect(fits("The night was dark.", false)).toBe(false);
    expect(fits("The night was dark.", true)).toBe(true);
    expect(fits("The night was dark and very long.", true)).toBe(false);
    expect(fits("The night was dark.\nSo dark.", true)).toBe(false);
    expect(editor.getText()).toBe("Pip peeked out.");
    expect(fits("Hi.", false)).toBe(true);
    expect(pageWordsFit("page-2", "Hi.", false)).toBe(false);
  });

  it("refuses a word-helper swap that wouldn't fit the page, and leaves the words as they were", async () => {
    holdAnimationFrames();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" />);
    const editor = await editorOf();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip was big.");
    });
    let changed = true;
    act(() => {
      changed = swapPageWord("page-1", "big", "extraordinary");
    });
    expect(changed).toBe(false);
    expect(editor.getText()).toBe("Pip was big.");
  });

  it("keeps the notice for a refused edit when the re-measure runs after it (SS-183)", async () => {
    const frames = holdAnimationFrames();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });

    // The mount re-measure is still waiting for its frame when the edit is refused.
    act(() => {
      editor.commands.insertContent(" The night was dark.");
    });
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();

    // The late frame measures the words that stayed, which fit: the notice must stay.
    frames.run();
    expect(editor.getText()).toBe("Pip peeked out.");
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();
  });

  it("clears a refusal's notice on the next accepted edit", async () => {
    const frames = holdAnimationFrames();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    frames.run();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });
    act(() => {
      editor.commands.insertContent(" The night was dark.");
    });
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();

    act(() => {
      editor.commands.deleteRange({ from: 1, to: 5 });
    });
    expect(editor.getText()).toBe("peeked out.");
    expect(screen.queryByText(FULL_NOTICE)).toBeNull();
  });

  it("clears a refusal's notice when a new layout gives the words room, and shows it when they really overflow", async () => {
    const frames = holdAnimationFrames();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    frames.run();
    pretendBoxHolds(20);
    act(() => {
      editor.commands.insertContent("Pip peeked out.");
    });
    act(() => {
      editor.commands.insertContent(" The night was dark.");
    });
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();

    // A bigger text box: the refusal is stale and the words fit.
    fireEvent.click(layoutButton("Words only"));
    pretendBoxHolds(20);
    frames.run();
    expect(screen.queryByText(FULL_NOTICE)).toBeNull();

    // A layout where the words don't fit: the overflow notice shows, every word kept.
    fireEvent.click(layoutButton("Picture on top, words below"));
    pretendBoxHolds(5);
    frames.run();
    expect(screen.getByText(FULL_NOTICE)).toBeTruthy();
    expect(editor.getText()).toBe("Pip peeked out.");
  });

  it("refuses typing in the middle too, without moving anything", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    pretendBoxHolds(20);
    editor.commands.insertContent("Pip peeked out.");
    editor.commands.setTextSelection(4);
    editor.commands.insertContent("quietly very slowly ");

    expect(editor.getText()).toBe("Pip peeked out.");
    expect(editor.state.selection.from).toBe(4);
  });

  it("refuses new empty lines once the page is full", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip peeked out.");
    const measure = screen.getByTestId("page-text-measure");
    Object.defineProperty(screen.getByTestId("page-text-box"), "clientHeight", { configurable: true, get: () => 100 });
    // Each paragraph is a line: two lines fill the box.
    Object.defineProperty(measure, "scrollHeight", { configurable: true, get: () => measure.childElementCount * 60 });
    editor.commands.enter();
    expect(editor.state.doc.childCount).toBe(1);
  });

  it("refuses a replacement that isn't longer but renders taller", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip ill out.");
    const measure = screen.getByTestId("page-text-measure");
    Object.defineProperty(screen.getByTestId("page-text-box"), "clientHeight", { configurable: true, get: () => 100 });
    // Wide letters (W) take more room than narrow ones (i, l): pretend each W is a line.
    Object.defineProperty(measure, "scrollHeight", {
      configurable: true,
      get: () => 60 + ((measure.textContent ?? "").match(/W/g)?.length ?? 0) * 60,
    });
    editor.commands.insertContentAt({ from: 5, to: 8 }, "WWW");
    expect(editor.getText()).toBe("Pip ill out.");
  });

  it("still lets the child delete words when the page is too full", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip peeked out of the cave.");
    pretendBoxHolds(10);
    editor.commands.deleteRange({ from: 1, to: 5 });
    expect(editor.getText()).toBe("peeked out of the cave.");
  });
});

describe("the story-text filter prompt (SS-106)", () => {
  it("saves the words as written and shows the gentle prompt when the server finds personal information", async () => {
    const onSaveText = vi.fn(async (text: string) => ({ personalInfo: text.includes("555") }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip called 555-010-0199.");

    expect(await screen.findByRole("status", { name: "Keep it private" })).toBeTruthy();
    expect(onSaveText).toHaveBeenLastCalledWith("Pip called 555-010-0199.");
    // The child's words are never changed or hidden.
    expect(editor.getText()).toBe("Pip called 555-010-0199.");

    // Dismissed, it stays away while the details are still there...
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    editor.commands.insertContent(" Hi!");
    await waitFor(() => expect(onSaveText).toHaveBeenLastCalledWith("Pip called 555-010-0199. Hi!"));
    expect(screen.queryByRole("status", { name: "Keep it private" })).toBeNull();

    // ...and comes back only after a clean save and a new finding.
    editor.commands.setContent("<p>Pip flew home.</p>", { emitUpdate: true });
    await waitFor(() => expect(onSaveText).toHaveBeenLastCalledWith("Pip flew home."));
    editor.commands.insertContent(" Call 555-010-0188.");
    expect(await screen.findByRole("status", { name: "Keep it private" })).toBeTruthy();
  });

  it("shows nothing when the server finds no personal information, or without a save hook", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={10} />);
    (await editorOf()).commands.insertContent("Pip peeked out.");
    await waitFor(() => expect(onSaveText).toHaveBeenCalled());
    expect(screen.queryByRole("status", { name: "Keep it private" })).toBeNull();
  });

  // Codex P2 (round 3) on 139e689: overlapping autosaves could land out of order.
  it("saves one at a time, sending only the newest words once a slow save finishes", async () => {
    let running = 0;
    let maxRunning = 0;
    const resolvers: (() => void)[] = [];
    const onSaveText = vi.fn((text: string) => {
      void text;
      running += 1;
      maxRunning = Math.max(maxRunning, running);
      return new Promise<{ personalInfo: boolean }>((resolve) => {
        resolvers.push(() => {
          running -= 1;
          resolve({ personalInfo: false });
        });
      });
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    editor.commands.insertContent("Pip");
    await waitFor(() => expect(onSaveText).toHaveBeenCalledTimes(1));

    // Two more edits while the first save is still in flight.
    editor.commands.insertContent(" flew");
    await new Promise((r) => setTimeout(r, 40));
    editor.commands.insertContent(" home.");
    await new Promise((r) => setTimeout(r, 40));
    expect(onSaveText).toHaveBeenCalledTimes(1);

    resolvers.shift()?.();
    await waitFor(() => expect(onSaveText).toHaveBeenCalledTimes(2));
    expect(onSaveText).toHaveBeenLastCalledWith("Pip flew home.");
    resolvers.shift()?.();
    await new Promise((r) => setTimeout(r, 40));
    expect(onSaveText).toHaveBeenCalledTimes(2);
    expect(maxRunning).toBe(1);
  });
});

describe("an AI version in the book (SS-86)", () => {
  const label = { text: "AI helper", kidText: "A computer helped with this." };

  it("shows nothing about AI when the page shows the child's drawing", () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    expect(screen.queryByTestId("ai-picture")).toBeNull();
  });

  it("labels the AI picture and undoes back to the drawing in one tap", () => {
    let undone = 0;
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} aiPicture={{ imageUrl: "/media/v1-token", label, onKeepOriginal: () => undone++ }} />);
    expect(screen.getByTestId("ai-picture")).toBeTruthy();
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("A computer helped with this.");
    fireEvent.click(screen.getByRole("button", { name: "Use my drawing" }));
    expect(undone).toBe(1);
  });

  it("locks every drawing control while the AI picture is shown, so the kept drawing can't change unseen (Codex, PR #43)", () => {
    render(
      <PageEditor trim="hardcover_8_5x8_5" mode="explorer" speller={speller} aiPicture={{ imageUrl: "/media/v1-token", label, onKeepOriginal: () => {} }} />,
    );
    // No tool rail, shapes or stickers panel, or layers panel to act on the hidden drawing.
    expect(screen.queryByRole("navigation", { name: "Drawing tools" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "Layers" })).toBeNull();
    expect(screen.getByRole("button", { name: "Undo drawing" })).toHaveProperty("disabled", true);
    expect(screen.getByRole("button", { name: "Redo drawing" })).toHaveProperty("disabled", true);
    // Keyboard undo does nothing either.
    fireEvent.keyDown(screen.getByTestId("page"), { key: "z", ctrlKey: true });
    expect(screen.getByRole("button", { name: "Undo drawing" })).toHaveProperty("disabled", true);
  });

  it("gives the tools back once the child's drawing is shown again", () => {
    render(<PageEditor trim="hardcover_8_5x8_5" mode="explorer" speller={speller} />);
    expect(screen.getByRole("navigation", { name: "Drawing tools" })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Layers" })).toBeTruthy();
    expect(screen.queryByTestId("ai-picture")).toBeNull();
  });
});

describe("a saved page (SS-70)", () => {
  it("opens with the page's saved words, layout and picture", async () => {
    render(
      <PageEditor
        trim="hardcover_8_5x8_5"
        speller={speller}
        initialLayout="picture_top"
        initialText={"Pip woke up.\n\n  The moon was gone! "}
        savedPictureUrl="/media/synthetic-token"
      />,
    );
    const editor = await editorOf();
    expect(editor.getText({ blockSeparator: "\n" })).toBe("Pip woke up.\n\n  The moon was gone! ");
    expect(layoutButton("Picture on top, words below").getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("saved-picture").getAttribute("src")).toBe("/media/synthetic-token");
    expect(screen.queryByText("Draw your picture here")).toBeNull();
  });

  it("reports a new layout", () => {
    const onLayoutChange = vi.fn();
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onLayoutChange={onLayoutChange} />);
    fireEvent.click(layoutButton("Words only"));
    expect(onLayoutChange).toHaveBeenCalledWith("text_only");
  });
});

describe("saving when the child moves on (SS-70)", () => {
  it("sends words still waiting for the pause when the editor closes, and doesn't resave the words it opened with", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    const { unmount } = render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={60_000} />);
    const editor = await editorOf();
    expect(onSaveText).not.toHaveBeenCalled();
    await act(async () => {
      editor.commands.insertContent(" The end.");
    });
    unmount();
    expect(onSaveText).toHaveBeenCalledTimes(1);
    expect(onSaveText).toHaveBeenLastCalledWith(editor.getText({ blockSeparator: "\n" }));
  });

  it("sends waiting words when the tab is hidden", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={60_000} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("Pip flew home.");
    });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    expect(onSaveText).toHaveBeenLastCalledWith("Pip flew home.");
  });
});

describe("finishing saves before a suggestion replaces the words (SS-90)", () => {
  it("sends waiting words and resolves only once that save has landed", async () => {
    let land: () => void = () => undefined;
    const onSaveText = vi.fn(
      () =>
        new Promise<{ personalInfo: boolean }>((resolve) => {
          land = () => resolve({ personalInfo: false });
        }),
    );
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={60_000} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("Pip flew home.");
    });
    let done = false;
    const flushed = flushPendingSaves().then(() => {
      done = true;
    });
    expect(onSaveText).toHaveBeenLastCalledWith("Pip flew home.");
    await Promise.resolve();
    expect(done).toBe(false);
    await act(async () => {
      land();
      await flushed;
    });
    expect(done).toBe(true);
  });

  it("the pause timer doesn't send the same words again after a flush sent them", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const onSaveText = vi.fn(async () => ({ personalInfo: false }));
      render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={1_000} />);
      const editor = await editorOf();
      await act(async () => {
        editor.commands.insertContent("Pip flew home.");
      });
      await act(async () => {
        await flushPendingSaves();
      });
      expect(onSaveText).toHaveBeenCalledTimes(1);
      await act(async () => {
        vi.advanceTimersByTime(2_000);
      });
      expect(onSaveText).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("undoing back to the words in flight replaces newer queued words, so the server ends with what's on screen", async () => {
    const landers: (() => void)[] = [];
    const onSaveText = vi.fn(
      () =>
        new Promise<{ personalInfo: boolean }>((resolve) => {
          landers.push(() => resolve({ personalInfo: false }));
        }),
    );
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("A");
    });
    await waitFor(() => expect(onSaveText).toHaveBeenCalledTimes(1)); // "A" in flight
    await act(async () => {
      editor.commands.insertContent("B");
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    }); // "AB" queued behind it
    await act(async () => {
      editor.commands.undo();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    await act(async () => {
      landers.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      landers.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(onSaveText.mock.calls.at(-1)).toEqual([editor.getText({ blockSeparator: "\n" })]);
  });

  it("adds dictated words (SS-72) after the page's words and saves them like typed words", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={10} />);
    await editorOf();
    let taken = false;
    await act(async () => {
      taken = appendPageWords("page-1", "The dragon flew home.");
    });
    expect(taken).toBe(true);
    await waitFor(async () => expect((await textbox()).textContent).toBe("Pip woke up. The dragon flew home."));
    await waitFor(() => expect(onSaveText).toHaveBeenCalledWith("Pip woke up. The dragon flew home."));
  });

  it("refuses dictated words that would take the page past what the server saves, and leaves the words as they were (Codex, PR #92)", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    const long = "a".repeat(1990);
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText={long} onSaveText={onSaveText} saveDelayMs={10} />);
    await editorOf();
    let taken = true;
    await act(async () => {
      taken = appendPageWords("page-1", "Synthetic words that are too many.");
    });
    expect(taken).toBe(false);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(onSaveText).not.toHaveBeenCalled();
  });

  it("swaps one word for the word helper (SS-78) as the child's own edit: only the first whole word, saved by the autosave, undone with undo", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="The nite was dark. A dark nite." onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    let changed = false;
    await act(async () => {
      changed = swapPageWord("page-1", "nite", "night");
    });
    expect(changed).toBe(true);
    expect(editor.getText()).toBe("The night was dark. A dark nite.");
    await waitFor(() => expect(onSaveText).toHaveBeenCalledWith("The night was dark. A dark nite."));
    act(() => {
      editor.commands.undo();
    });
    expect(editor.getText()).toBe("The nite was dark. A dark nite.");
  });

  it("changes nothing for the word helper when the word isn't on the page, is only part of a longer word, or the page isn't this person's", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    const first = render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="The bigger dragon." onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    let changed = true;
    await act(async () => {
      changed = swapPageWord("page-1", "big", "huge") || swapPageWord("page-1", "castle", "fortress") || swapPageWord("page-2", "bigger", "huger");
    });
    expect(changed).toBe(false);
    expect(editor.getText()).toBe("The bigger dragon.");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(onSaveText).not.toHaveBeenCalled();
    first.unmount();

    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="The bigger dragon." canWrite={false} />);
    await editorOf();
    await act(async () => {
      changed = swapPageWord("page-1", "bigger", "huger");
    });
    expect(changed).toBe(false);
    expect((await textbox()).textContent).toBe("The bigger dragon.");
  });

  it("refuses dictated words on a page this person can't write", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." canWrite={false} />);
    await editorOf();
    let taken = true;
    await act(async () => {
      taken = appendPageWords("page-1", "Synthetic words");
    });
    expect(taken).toBe(false);
    expect((await textbox()).textContent).toBe("Pip woke up.");
  });

  it("shows words the server just saved in place, without sending them back or losing the drawing tools' state", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={10} />);
    await editorOf();
    // Editor state that a reload would reset: a layout the child just picked.
    fireEvent.click(layoutButton("Words only"));
    await act(async () => {
      replacePageWords("page-2", "Another page's words.");
    });
    expect((await textbox()).textContent).toBe("Pip woke up.");
    await act(async () => {
      replacePageWords("page-1", "The dragon flew home.");
    });
    await waitFor(async () => expect((await textbox()).textContent).toBe("The dragon flew home."));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(onSaveText).not.toHaveBeenCalled();
    // The rest of the editor stayed mounted: the layout the child picked is still picked.
    expect(layoutButton("Words only").getAttribute("aria-pressed")).toBe("true");
  });

  it("a new version the parent picked takes the words' place, is saved, and can be undone (SS-238)", async () => {
    const onSaveText = vi.fn().mockResolvedValue({ ok: true, status: "saved" });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    let taken = false;
    await act(async () => {
      expect(setPageWords("page-2", "Another page's words.")).toBe(false);
      taken = setPageWords("page-1", "Pip leapt out of bed.");
    });
    expect(taken).toBe(true);
    expect((await textbox()).textContent).toBe("Pip leapt out of bed.");
    await waitFor(() => expect(onSaveText.mock.calls.some(([t]) => t === "Pip leapt out of bed.")).toBe(true));
    await act(async () => {
      editor.commands.undo();
    });
    expect((await textbox()).textContent).toBe("Pip woke up.");
  });

  it("the draft panel's new version goes in after its own lock on the words, once the old ones are kept (SS-238)", async () => {
    const label = { text: "AI helper", kidText: "A computer helped with this." };
    const onSaveText = vi.fn().mockResolvedValue({ ok: true, status: "saved" });
    // As long as a real round trip: the editor has rendered its locked state by the time the words are kept.
    const keep = vi.fn(() => new Promise<{ ok: boolean }>((resolve) => setTimeout(() => resolve({ ok: document.querySelector("[contenteditable]")?.getAttribute("contenteditable") === "false" }), 50)));
    render(
      <>
        <PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={10} />
        <PageDraftPanel
          pageId="page-1"
          label={label}
          ask={vi.fn().mockResolvedValue({ ok: true, draft: "Pip leapt out of bed.", label })}
          keep={keep}
          hasWords
          fits={(words, rewrite) => pageWordsFit("page-1", words, rewrite)}
          onAdd={(words) => appendPageWords("page-1", words)}
          onReplace={(words) => setPageWords("page-1", words)}
        />
      </>,
    );
    await editorOf();
    fireEvent.click(screen.getByRole("button", { name: "Write this page a new way" }));
    fireEvent.click(await screen.findByRole("button", { name: "Use this instead" }));
    await screen.findByText(/Your page has the new version/);
    expect(keep).toHaveBeenCalledTimes(1);
    expect((await textbox()).textContent).toBe("Pip leapt out of bed.");
    expect((await textbox()).getAttribute("contenteditable")).toBe("true");
    await waitFor(() => expect(onSaveText.mock.calls.some(([t]) => t === "Pip leapt out of bed.")).toBe(true));
  });

  it("locking the words stops typing until they're unlocked", async () => {
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." />);
    await editorOf();
    let releaseOther: () => void = () => undefined;
    await act(async () => {
      releaseOther = lockPageWords("page-2");
    });
    expect((await textbox()).getAttribute("contenteditable")).toBe("true");
    releaseOther();
    let release: () => void = () => undefined;
    await act(async () => {
      release = lockPageWords("page-1");
    });
    await waitFor(async () => expect((await textbox()).getAttribute("contenteditable")).toBe("false"));
    // The layout is locked with the words: a restore (SS-76) replaces it too.
    expect((layoutButton("Words only") as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      release();
    });
    await waitFor(async () => expect((await textbox()).getAttribute("contenteditable")).toBe("true"));
    expect((layoutButton("Words only") as HTMLButtonElement).disabled).toBe(false);
  });

  it("a flush reports words that failed to save (SS-76: a restore stops instead of losing them)", async () => {
    const onSaveText = vi.fn(async (): Promise<{ personalInfo: boolean }> => {
      throw new Error("offline");
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" onSaveText={onSaveText} saveDelayMs={10_000} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("Pip flew home.");
    });
    let ok: boolean | undefined;
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(onSaveText).toHaveBeenCalled();
    expect(ok).toBe(false);
  });

  it("after a failed save, going back to the saved words leaves nothing unsaved (SS-76)", async () => {
    const onSaveText = vi.fn(async (): Promise<{ personalInfo: boolean }> => {
      throw new Error("offline");
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={10_000} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent(" More.");
    });
    let ok: boolean | undefined;
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(false);
    // The child takes the new words out again: the server already has these words.
    await act(async () => {
      editor.commands.setContent("<p>Pip woke up.</p>");
    });
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(true);
    expect(onSaveText).toHaveBeenCalledTimes(1);
  });

  it("a flush retries words whose save failed, without another change (SS-76)", async () => {
    let fail = true;
    const onSaveText = vi.fn(async (): Promise<{ personalInfo: boolean }> => {
      if (fail) throw new Error("offline");
      return { personalInfo: false };
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" onSaveText={onSaveText} saveDelayMs={10_000} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("Pip flew home.");
    });
    let ok: boolean | undefined;
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(false);
    // Back online: the next flush sends the same words again and reports them saved.
    fail = false;
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(true);
    expect(onSaveText).toHaveBeenCalledTimes(2);
    expect(onSaveText.mock.calls[1]).toEqual(onSaveText.mock.calls[0]);
  });

  it("after a failed save, going back to those same words saves them again", async () => {
    let fail = true;
    const onSaveText = vi.fn(async (_text: string) => {
      if (fail) throw new Error("offline");
      return { personalInfo: false };
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} onSaveText={onSaveText} saveDelayMs={10} />);
    const editor = await editorOf();
    await act(async () => {
      editor.commands.insertContent("Pip flew home.");
    });
    // The save of these words has run, and failed, before anything else.
    await waitFor(() => expect(onSaveText.mock.calls.some(([text]) => text === "Pip flew home.")).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    fail = false;
    const before = onSaveText.mock.calls.length;
    // Type a letter and take it back before the pause: the words are the failed ones again.
    await act(async () => {
      editor.commands.insertContent("!");
      const end = editor.state.doc.content.size;
      editor.commands.deleteRange({ from: end - 2, to: end - 1 });
    });
    await act(async () => {
      await flushPendingSaves();
    });
    expect(onSaveText.mock.calls.slice(before)).toEqual([["Pip flew home."]]);
  });

  it("after a suggestion's words, a failed save falls back to those words, so going back to the old draft saves it", async () => {
    let fail = false;
    const onSaveText = vi.fn(async (_text: string) => {
      if (fail) throw new Error("offline");
      return { personalInfo: false };
    });
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} pageId="page-1" initialText="Old draft." onSaveText={onSaveText} saveDelayMs={10} />);
    await editorOf();
    await act(async () => {
      replacePageWords("page-1", "Suggested words.");
    });
    await waitFor(async () => expect((await textbox()).textContent).toBe("Suggested words."));
    const fresh = await editorOf();
    fail = true;
    await act(async () => {
      fresh.commands.setContent("<p>Suggested words. More</p>", { emitUpdate: true });
    });
    await waitFor(() => expect(onSaveText.mock.calls.some(([t]) => t === "Suggested words. More")).toBe(true));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    fail = false;
    const before = onSaveText.mock.calls.length;
    // Back to the old draft's words: the server has the suggestion, so this must be saved.
    await act(async () => {
      fresh.commands.setContent("<p>Old draft.</p>", { emitUpdate: true });
    });
    await act(async () => {
      await flushPendingSaves();
    });
    expect(onSaveText.mock.calls.slice(before)).toEqual([["Old draft."]]);
  });

  it("resolves at once with nothing waiting or in flight", async () => {
    const onSaveText = vi.fn(async () => ({ personalInfo: false }));
    render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} initialText="Pip woke up." onSaveText={onSaveText} saveDelayMs={60_000} />);
    await editorOf();
    await flushPendingSaves();
    expect(onSaveText).not.toHaveBeenCalled();
  });
});

describe("the saved picture's preview (SS-70)", () => {
  it("switches to a copy kept in the tab, so it still shows after a save replaces the file", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["png"], { type: "image/png" }) } as Response);
    const created = vi.fn(() => "blob:synthetic-copy");
    const revoked = vi.fn();
    Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
    try {
      const { unmount } = render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} savedPictureUrl="/media/synthetic-token" />);
      await waitFor(() => expect(screen.getByTestId("saved-picture").getAttribute("src")).toBe("blob:synthetic-copy"));
      expect(fetchMock).toHaveBeenCalledWith("/media/synthetic-token", { credentials: "same-origin" });
      // Leaving the picture layouts and coming back keeps the copy.
      fireEvent.click(layoutButton("Words only"));
      fireEvent.click(layoutButton("Picture on top, words below"));
      expect(screen.getByTestId("saved-picture").getAttribute("src")).toBe("blob:synthetic-copy");
      unmount();
      expect(revoked).toHaveBeenCalledWith("blob:synthetic-copy");
    } finally {
      fetchMock.mockRestore();
    }
  });

  it("keeps the picture it opened on when the page re-renders with a newer URL (SS-76: opening the history)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue({ ok: true, blob: async () => new Blob(["png"], { type: "image/png" }) } as Response);
    Object.assign(URL, { createObjectURL: vi.fn(() => "blob:opened-copy"), revokeObjectURL: vi.fn() });
    try {
      const { rerender } = render(<PageEditor trim="hardcover_8_5x8_5" speller={speller} savedPictureUrl="/media/opened" />);
      await waitFor(() => expect(screen.getByTestId("saved-picture").getAttribute("src")).toBe("blob:opened-copy"));
      // The new URL points at a picture that already holds this session's strokes.
      rerender(<PageEditor trim="hardcover_8_5x8_5" speller={speller} savedPictureUrl="/media/after-save" />);
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      // Neither the preview nor the autosave's picture underneath loads the newer one.
      expect(fetchMock).not.toHaveBeenCalledWith("/media/after-save", expect.anything());
      expect(screen.getByTestId("saved-picture").getAttribute("src")).toBe("blob:opened-copy");
    } finally {
      fetchMock.mockRestore();
    }
  });
});
