// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// The server actions are replaced: this checks the wiring, not the data layer
// (tested in their own authz tests).
const keepOriginalDrawingAction = vi.fn();
const chooseAiVersionAction = vi.fn();
vi.mock("@/lib/aiVersions/actions", () => ({
  keepOriginalDrawingAction: (input: unknown) => keepOriginalDrawingAction(input),
  chooseAiVersionAction: (input: unknown) => chooseAiVersionAction(input),
}));
vi.mock("@/lib/pagePicture/actions", () => ({ requestPagePictureAction: vi.fn(), pagePictureStatusAction: vi.fn() }));
vi.mock("@/lib/magicPolish/actions", () => ({ requestMagicPolishAction: vi.fn(), magicPolishStatusAction: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn(), push: (href: string) => push(href) }) }));
const push = vi.fn();
const savePageLayoutAction = vi.fn();
const savePageTextAction = vi.fn(async (_input: unknown) => ({ ok: true, personalInfo: false }));
vi.mock("@/lib/editor/pageActions", () => ({
  savePageTextAction: (input: unknown) => savePageTextAction(input),
  savePageLayoutAction: (input: unknown) => savePageLayoutAction(input),
}));
const writeStoryDraftAction = vi.fn();
const undoStoryDraftAction = vi.fn();
vi.mock("@/lib/storyDraft/actions", () => ({ writeStoryDraftAction: (input: unknown) => writeStoryDraftAction(input), undoStoryDraftAction: (input: unknown) => undoStoryDraftAction(input) }));
vi.mock("@/lib/storyCoach/actions", () => ({ askStoryCoachAction: vi.fn() }));
vi.mock("@/lib/editor/drawingActions", () => ({ startDrawingUploadAction: vi.fn(), setPageDrawingAction: vi.fn() }));

const { BookPageEditor } = await import("./BookPageEditor");
const { appendPageWords, flushPendingSaves } = await import("@/lib/editor/pendingSaves");

afterEach(cleanup);

const page = {
  bookId: "book-a",
  pageId: "page-1",
  number: 2,
  pageCount: 12,
  layout: "picture_top",
  text: "",
  savedPictureUrl: "/media/original-1",
  aiPicture: { imageUrl: "/media/ai-1", label: { text: "Polished with an AI helper", kidText: "AI helper" } },
} as const;

describe("BookPageEditor", () => {
  it("shows the AI version chosen for the book, and 'Use my drawing' brings the child's own back", async () => {
    keepOriginalDrawingAction.mockResolvedValue({ ok: true, picture: { pageId: "page-1", originalImageUrl: null, versions: [], shownVersionId: null } });
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={page} />);
    const keep = screen.getByRole("button", { name: /use my drawing/i });
    await act(async () => {
      fireEvent.click(keep);
    });
    expect(keepOriginalDrawingAction).toHaveBeenCalledWith({ pageId: "page-1" });
    expect(screen.queryByRole("button", { name: /use my drawing/i })).toBeNull();
  });

  it("Magic Polish (SS-84): only when the server offers it; a choice in the picker shows on the page, labelled", async () => {
    const { rerender } = render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    expect(screen.queryByRole("heading", { name: "Magic Polish" })).toBeNull();
    const aiLabel = { text: "AI helper", kidText: "A computer helped with this." };
    const picture = (shownVersionId: string | null) => ({
      pageId: "page-1",
      originalImageUrl: "/media/original-1",
      shownVersionId,
      versions: [{ id: "v1", name: "Version 1", imageUrl: "/media/v1", feature: "magic_polish" as const, inBook: shownVersionId === "v1", label: aiLabel }],
    });
    chooseAiVersionAction.mockResolvedValue({ ok: true, picture: picture("v1") });
    rerender(
      <BookPageEditor
        trim="hardcover_8_5x8_5"
        mode="junior"
        page={{ ...page, aiPicture: undefined, magicPolish: { label: aiLabel, picture: picture(null), madeBy: "Kid A", latest: null } }}
      />,
    );
    expect(screen.queryByTestId("ai-picture")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(chooseAiVersionAction).toHaveBeenCalledWith({ pageId: "page-1", versionId: "v1" });
    expect(screen.getByTestId("ai-picture")).toBeTruthy();
  });

  it("page pictures (SS-237): only when the server offers them; on a page with no drawing the undo says so", async () => {
    const aiLabel = { text: "AI helper", kidText: "A computer made this picture." };
    const undrawn = { ...page, aiPicture: undefined, savedPictureUrl: undefined };
    const { rerender } = render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={undrawn} />);
    expect(screen.queryByRole("heading", { name: "Picture from my words" })).toBeNull();
    const picture = (shownVersionId: string | null) => ({
      pageId: "page-1",
      originalImageUrl: null,
      shownVersionId,
      versions: [{ id: "v1", name: "Version 1", imageUrl: "/media/v1", feature: "page_picture" as const, inBook: shownVersionId === "v1", label: aiLabel }],
    });
    chooseAiVersionAction.mockResolvedValue({ ok: true, picture: picture("v1") });
    rerender(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...undrawn, pagePictures: { label: aiLabel, picture: picture(null), madeBy: "Kid A", latest: null } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Choose a picture" }));
    fireEvent.click(screen.getByRole("radio", { name: /Version 1/ }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    });
    expect(screen.getByTestId("ai-picture").textContent).toContain("A computer made this picture.");
    expect(screen.getByRole("button", { name: "Draw my own" })).toBeTruthy();
  });

  it("a flush resends a layout whose save failed, and reports whether it landed (SS-76)", async () => {
    savePageLayoutAction.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({ ok: false, reason: "failed" }).mockResolvedValue({ ok: true });
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Words only" }));
    });
    let ok: boolean | undefined;
    // The first try failed and the resend fails too: still unsaved.
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(false);
    // Back online: the next flush resends the same layout and it lands.
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(true);
    expect(savePageLayoutAction).toHaveBeenCalledTimes(3);
    expect(savePageLayoutAction).toHaveBeenLastCalledWith({ pageId: "page-1", layout: "text_only" });
    // Nothing left: the next flush sends nothing.
    await act(async () => {
      ok = await flushPendingSaves();
    });
    expect(ok).toBe(true);
    expect(savePageLayoutAction).toHaveBeenCalledTimes(3);
  });

  it("shows whether the page is saved, and saves before going to the next page or finishing the book (SS-244)", async () => {
    const saved = () => screen.getAllByRole("status").map((status) => status.textContent);
    savePageLayoutAction.mockReset();
    savePageLayoutAction.mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true });
    const { unmount } = render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    expect(saved()).toContain("Saved");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Words only" }));
    });
    expect(saved().join()).toContain("Not saved yet");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and go to page 3" }));
    });
    expect(saved()).toContain("Saved");
    expect(push).toHaveBeenCalledWith("/books/book-a/pages/3");
    unmount();
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, number: 12, aiPicture: undefined }} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Finish and see my book" }));
    });
    expect(push).toHaveBeenLastCalledWith("/books/book-a/flipbook");
  });

  it("links the pages around it and the plan", () => {
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    expect(screen.getByRole("link", { name: "Back a page" }).getAttribute("href")).toBe("/books/book-a/pages/1");
    expect(screen.getByRole("link", { name: "Next page" }).getAttribute("href")).toBe("/books/book-a/pages/3");
    expect(screen.getByRole("link", { name: "Page 11" }).getAttribute("href")).toBe("/books/book-a/pages/11");
  });

  it("scribe mode (SS-72): words typed for a child are saved for that child before the choice changes (Codex, PR #92)", async () => {
    savePageTextAction.mockClear();
    const scribe = {
      children: [
        { childProfileId: "child-a", nickname: "Kid A" },
        { childProfileId: "child-b", nickname: "Kid B" },
      ],
      creditedChild: null,
      lockedToOther: false,
    };
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="explorer" page={{ ...page, aiPicture: undefined, scribe }} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "For Kid A" }));
    });
    const box = (await screen.findByRole("textbox", { name: "Words for this page" })) as HTMLElement & { editor?: { commands: { insertContent: (t: string) => void } } };
    await act(async () => {
      box.editor?.commands.insertContent("Synthetic first words");
    });
    // Before the autosave's pause runs out, the parent switches to their own words.
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "My own words" }));
    });
    expect(savePageTextAction).toHaveBeenCalledWith({ pageId: "page-1", text: "Synthetic first words", scribeFor: "child-a" });
    expect(screen.getByRole("radio", { name: "My own words" }).getAttribute("aria-checked")).toBe("true");
    // The page's words are now Kid A's: only Kid A is offered.
    expect(screen.queryByRole("radio", { name: "For Kid B" })).toBeNull();
  });

  it("scribe mode (SS-72): a save refused because the page's words are someone else's now stops scribing and says so (code-review, PR #92)", async () => {
    savePageTextAction.mockReset();
    // The server refuses every save that writes for Kid B: Kid A's words landed first.
    savePageTextAction.mockImplementation(async (input: unknown) =>
      typeof input === "object" && input !== null && "scribeFor" in input ? ({ ok: false, reason: "credit" } as never) : { ok: true, personalInfo: false },
    );
    const scribe = { children: [{ childProfileId: "child-b", nickname: "Kid B" }], creditedChild: null, lockedToOther: false };
    render(<BookPageEditor trim="hardcover_8_5x8_5" mode="explorer" page={{ ...page, aiPicture: undefined, scribe }} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: "For Kid B" }));
    });
    const box = (await screen.findByRole("textbox", { name: "Words for this page" })) as HTMLElement & { editor?: { commands: { insertContent: (t: string) => void } } };
    await act(async () => {
      box.editor?.commands.insertContent("Synthetic words");
    });
    await act(async () => {
      await flushPendingSaves();
    });
    expect(savePageTextAction).toHaveBeenCalledWith({ pageId: "page-1", text: "Synthetic words", scribeFor: "child-b" });
    expect(screen.getByText(/credited to someone else/)).toBeTruthy();
    expect(screen.queryByRole("radio", { name: "For Kid B" })).toBeNull();
    // The words are sent again without the refused choice, and land.
    let saved = false;
    await act(async () => {
      saved = await flushPendingSaves();
    });
    expect(savePageTextAction).toHaveBeenLastCalledWith({ pageId: "page-1", text: "Synthetic words" });
    expect(saved).toBe(true);
  });

  it("an empty page offers to write the empty pages, and shows this page's new words, labelled and not sent back (SS-247)", async () => {
    const label = { text: "AI helper", kidText: "A computer helped with this." };
    savePageTextAction.mockClear();
    const { rerender } = render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined }} />);
    expect(screen.queryByRole("button", { name: "Write my empty pages" })).toBeNull();
    rerender(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...page, aiPicture: undefined, emptyPages: { label } }} />);
    expect(screen.queryByTestId("drafted-words")).toBeNull();
    writeStoryDraftAction.mockResolvedValue({ ok: false, reason: "no_draft" });
    fireEvent.click(screen.getByRole("button", { name: "Write my empty pages" }));
    await screen.findByText(/No draft came back/);
    writeStoryDraftAction.mockResolvedValue({ ok: true, filled: [{ pageId: "page-1", number: 2, words: "Olo flew home." }, { pageId: "page-2", number: 3, words: "Olo slept." }], missing: [] });
    fireEvent.click(screen.getByRole("button", { name: "Write my empty pages" }));
    await screen.findByText(/2 pages have their first words/);
    expect(writeStoryDraftAction).toHaveBeenLastCalledWith({ bookId: "book-a" });
    expect((await screen.findByRole("textbox", { name: "Words for this page" })).textContent).toContain("Olo flew home.");
    expect(screen.getByTestId("drafted-words").textContent).toContain("AI helper");
    await act(async () => void (await flushPendingSaves()));
    expect(savePageTextAction).not.toHaveBeenCalled();
  });

  describe("a story draft writing the book while the author moves between pages (SS-247)", () => {
    const label = { text: "AI helper", kidText: "A computer helped with this." };
    const empty = { ...page, aiPicture: undefined, emptyPages: { label } };
    // Each test has its own book and pages: the tab remembers words no page has shown yet.
    const result = (bookId: string) => ({ ok: true, filled: [{ pageId: `${bookId}-1`, number: 2, words: "Olo flew home." }, { pageId: `${bookId}-2`, number: 3, words: "Olo slept." }], missing: [] });
    const show = (over: object) => render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...empty, ...over }} />);
    const words = () => screen.findByRole("textbox", { name: "Words for this page" });
    const startWriting = async (bookId: string) => {
      let finish: (value: unknown) => void = () => undefined;
      writeStoryDraftAction.mockReset();
      writeStoryDraftAction.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      savePageTextAction.mockClear();
      show({ bookId, pageId: `${bookId}-1` });
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Write my empty pages" })));
      cleanup();
      return (value: unknown) => act(async () => finish(value));
    };

    it("a page opened meanwhile is locked, then shows its words as saved", async () => {
      const finish = await startWriting("book-b");
      show({ bookId: "book-b", pageId: "book-b-2", number: 3 });
      expect(screen.getByText(/Writing your pages/)).toBeTruthy();
      expect((await words()).getAttribute("contenteditable")).toBe("false");
      await finish(result("book-b"));
      await vi.waitFor(async () => expect((await words()).textContent).toContain("Olo slept."));
      expect((await words()).getAttribute("contenteditable")).toBe("true");
      expect(screen.getByTestId("drafted-words")).toBeTruthy();
      await act(async () => void (await flushPendingSaves()));
      expect(savePageTextAction).not.toHaveBeenCalled();
      expect(writeStoryDraftAction).toHaveBeenCalledTimes(1);
    });

    it("a page that opens empty just after the draft ends gets its words, once", async () => {
      const finish = await startWriting("book-c");
      await finish(result("book-c"));
      show({ bookId: "book-c", pageId: "book-c-2", number: 3 });
      expect((await words()).textContent).toContain("Olo slept.");
      cleanup();
      show({ bookId: "book-c", pageId: "book-c-2", number: 3 });
      expect((await words()).textContent).not.toContain("Olo slept.");
    });

    it("a page that already has words keeps them and stays open to changes", async () => {
      const finish = await startWriting("book-d");
      show({ bookId: "book-d", pageId: "book-d-2", number: 3, text: "My own words.", emptyPages: undefined });
      expect((await words()).getAttribute("contenteditable")).toBe("true");
      await finish(result("book-d"));
      expect((await words()).textContent).toContain("My own words.");
    });

    it("a draft that fails says so on the page now open, and unlocks it", async () => {
      const finish = await startWriting("book-e");
      show({ bookId: "book-e", pageId: "book-e-2", number: 3 });
      await finish({ ok: false, reason: "no_draft" });
      expect(await screen.findByText(/No draft came back/)).toBeTruthy();
      expect((await words()).getAttribute("contenteditable")).toBe("true");
    });
  });

  describe("undoing the AI words (SS-248)", () => {
    const label = { text: "AI helper", kidText: "A computer helped with this." };
    const drafted = { ...page, aiPicture: undefined, text: "Olo flew home.", draftedLabel: label, canUndoDraft: true };
    const undoButton = () => screen.queryByRole("button", { name: /Undo the AI words/ });
    const words = () => screen.findByRole("textbox", { name: "Words for this page" });

    it("takes the words off the page as saved, and the label with them, also for words typed after", async () => {
      savePageTextAction.mockClear();
      undoStoryDraftAction.mockResolvedValue({ ok: true });
      render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={drafted} />);
      expect((await words()).textContent).toContain("Olo flew home.");
      await act(async () => void fireEvent.click(undoButton()!));
      expect(undoStoryDraftAction).toHaveBeenCalledWith({ pageId: "page-1" });
      expect((await words()).textContent).not.toContain("Olo");
      expect((await words()).getAttribute("contenteditable")).toBe("true");
      expect(screen.queryByTestId("drafted-words")).toBeNull();
      await act(async () => void (await flushPendingSaves()));
      expect(savePageTextAction).not.toHaveBeenCalled();
      act(() => void appendPageWords("page-1", "My own words."));
      await act(async () => void (await flushPendingSaves()));
      expect(savePageTextAction).toHaveBeenCalledWith({ pageId: "page-1", text: "My own words." });
      expect(screen.queryByTestId("drafted-words")).toBeNull();
    });

    it("a refused undo leaves the words, unlocked, to try again", async () => {
      undoStoryDraftAction.mockResolvedValue({ ok: false });
      render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={drafted} />);
      await act(async () => void fireEvent.click(undoButton()!));
      expect((await words()).textContent).toContain("Olo flew home.");
      expect((await words()).getAttribute("contenteditable")).toBe("true");
      expect(undoButton()).toBeTruthy();
    });

    it("isn't offered when the server says there is none to undo", () => {
      render(<BookPageEditor trim="hardcover_8_5x8_5" mode="junior" page={{ ...drafted, canUndoDraft: false }} />);
      expect(screen.getByTestId("drafted-words")).toBeTruthy();
      expect(undoButton()).toBeNull();
    });
  });
});
