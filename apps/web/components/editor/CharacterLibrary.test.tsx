// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/toast/Toaster";
import { loadTestSpeller } from "@/lib/editor/test-speller";
import { currentToasts, dismissToast } from "@/lib/toast";
import type { CharacterTile } from "@/lib/editor/characterTypes";
import { characterName } from "./CharacterPanel";
import { clampCharacterSize, initialCharacterSize, PageEditor } from "./PageEditor";
import { useCharacterLibrary, type CharacterLibrary, type LibraryActions } from "./useCharacterLibrary";

// The character library in the editor (SS-75): "My characters" shows the
// family's saved characters, puts one on the page to move, resize and flip,
// and saves the whole picture or a part as a new one. Synthetic pictures
// only; jsdom has no canvas, so cutting out and image loading are fakes.

const speller = loadTestSpeller();
/** The editor with the toasts its layout shows (SS-241). */
const shown = (editor: ReactElement) =>
  render(
    <>
      {editor}
      <Toaster />
    </>,
  );
afterEach(() => {
  cleanup();
  for (const t of currentToasts()) dismissToast(t.id);
});

const image = { synthetic: true } as unknown as CanvasImageSource;

function library(overrides: Partial<CharacterLibrary> = {}): CharacterLibrary {
  return {
    tiles: [
      { id: "character-2", src: "blob:two", canRemove: false },
      { id: "character-1", src: "blob:one", canRemove: true },
    ],
    full: false,
    save: vi.fn(async () => "saved" as const),
    remove: vi.fn(async () => true),
    ...overrides,
  };
}

function editor(lib: CharacterLibrary, props: Partial<Parameters<typeof PageEditor>[0]> = {}) {
  const cutOut = vi.fn(async () => ({ png: new Blob(["png"], { type: "image/png" }), aspect: 1 }));
  const loadImage = vi.fn(async () => ({ image, aspect: 1.5 }));
  shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} characters={lib} cutOut={cutOut} loadImage={loadImage} {...props} />);
  return { cutOut, loadImage };
}

describe("My characters panel", () => {
  it("names characters oldest first, so a name stays put as new ones arrive", () => {
    expect([0, 1, 2].map((i) => characterName(i, 3))).toEqual(["Character 3", "Character 2", "Character 1"]);
  });

  it("shows the family's characters with big targets, and nothing without a library", () => {
    editor(library());
    expect(screen.getByRole("heading", { name: "My characters" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Put Character 2 on your picture" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Put Character 1 on your picture" })).toBeTruthy();
    cleanup();
    shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    expect(screen.queryByRole("heading", { name: "My characters" })).toBeNull();
  });

  it("hides while the AI picture is shown or the child can't draw here", () => {
    editor(library(), { canDraw: false });
    expect(screen.queryByRole("heading", { name: "My characters" })).toBeNull();
    cleanup();
    editor(library(), { aiPicture: { imageUrl: "/media/t", label: { text: "AI helper", kidText: "A computer helped with this." }, onKeepOriginal: () => {} } });
    expect(screen.queryByRole("heading", { name: "My characters" })).toBeNull();
  });

  it("puts a character in the middle of the picture, ready to move, resize, flip or remove", async () => {
    const { loadImage } = editor(library());
    fireEvent.click(screen.getByRole("button", { name: "Put Character 1 on your picture" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Flip" })).toBeTruthy());
    expect(loadImage).toHaveBeenCalledWith("blob:one");
    expect(screen.getByTestId("drawing-canvas").getAttribute("aria-label")).toContain("1 mark");
    // Each change is one undo step.
    fireEvent.click(screen.getByRole("button", { name: "Flip" }));
    fireEvent.click(screen.getByRole("button", { name: "Bigger" }));
    fireEvent.click(screen.getByRole("button", { name: "Move left" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo drawing" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo drawing" }));
    fireEvent.click(screen.getByRole("button", { name: "Undo drawing" }));
    expect(screen.getByTestId("drawing-canvas").getAttribute("aria-label")).toContain("1 mark");
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByTestId("drawing-canvas").getAttribute("aria-label")).toContain("0 marks");
    expect(screen.queryByRole("button", { name: "Flip" })).toBeNull();
  });

  it("tapping an empty spot after placing a character lets go of it and adds nothing (Codex, PR #84)", async () => {
    editor(library());
    fireEvent.click(screen.getByRole("button", { name: "Put Character 1 on your picture" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Flip" })).toBeTruthy());
    const canvas = screen.getByTestId("drawing-canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    // Far from the character in the middle of the picture.
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 5, clientY: 5 });
    expect(canvas.getAttribute("aria-label")).toContain("1 mark");
    expect(screen.queryByRole("button", { name: "Flip" })).toBeNull();
  });

  it("says so when a character's picture doesn't load, and puts nothing on the page", async () => {
    const loadImage = vi.fn(async () => {
      throw new Error("synthetic");
    });
    shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} characters={library()} loadImage={loadImage} />);
    fireEvent.click(screen.getByRole("button", { name: "Put Character 1 on your picture" }));
    expect(await screen.findByText("That character didn’t load. Try again.")).toBeTruthy();
    expect(screen.getByTestId("drawing-canvas").getAttribute("aria-label")).toContain("0 marks");
  });

  it("saves the whole picture as a new character", async () => {
    const lib = library();
    const { cutOut } = editor(lib);
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    fireEvent.click(screen.getByRole("button", { name: "Save my whole picture" }));
    expect(await screen.findByText("Saved to My characters!")).toBeTruthy();
    expect(cutOut).toHaveBeenCalledTimes(1);
    // The whole picture box of the layout.
    const [, area, picture] = cutOut.mock.calls[0] as unknown as [unknown, unknown, unknown];
    expect(area).toEqual(picture);
    expect(lib.save).toHaveBeenCalledWith(expect.any(Blob));
  });

  it("cuts out a part dragged on the picture", async () => {
    const lib = library();
    const { cutOut } = editor(lib);
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    fireEvent.click(screen.getByRole("button", { name: "Cut out a part" }));
    expect(screen.getByText("Drag a box around the part to save.")).toBeTruthy();
    const canvas = screen.getByTestId("drawing-canvas");
    canvas.getBoundingClientRect = () => ({ left: 0, top: 0, right: 600, bottom: 400, width: 600, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    fireEvent.pointerDown(canvas, { pointerId: 1, button: 0, clientX: 60, clientY: 60 });
    fireEvent.pointerMove(canvas, { pointerId: 1, clientX: 200, clientY: 220 });
    fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 200, clientY: 220 });
    expect(await screen.findByText("Saved to My characters!")).toBeTruthy();
    const area = (cutOut.mock.calls[0] as unknown as [unknown, { width: number; height: number }])[1];
    expect(area.width).toBeGreaterThan(1);
    expect(area.height).toBeGreaterThan(1);
    expect(screen.queryByText("Drag a box around the part to save.")).toBeNull();
  });

  it("says when there's nothing drawn to save, and saves nothing", async () => {
    const lib = library();
    const cutOut = vi.fn(async () => null);
    shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} characters={lib} cutOut={cutOut} />);
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    fireEvent.click(screen.getByRole("button", { name: "Save my whole picture" }));
    expect(await screen.findByText("There’s nothing drawn there yet.")).toBeTruthy();
    expect(lib.save).not.toHaveBeenCalled();
  });

  it("says when a save didn't work, or the library is full", async () => {
    editor(library({ save: vi.fn(async () => "failed" as const) }));
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    fireEvent.click(screen.getByRole("button", { name: "Save my whole picture" }));
    expect(await screen.findByText("That didn’t save. Try again.")).toBeTruthy();
    cleanup();
    editor(library({ full: true }));
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    expect(screen.getByText("Your characters are full. Remove one to save another.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Save my whole picture" })).toBeNull();
  });

  it("says nothing on the next page when a save ends after the child has left (Codex, PR #165)", async () => {
    let finish: (outcome: "saved") => void = () => undefined;
    const save = vi.fn(() => new Promise<"saved">((resolve) => (finish = resolve)));
    window.history.replaceState(null, "", "/books/book-a/pages/1");
    editor(library({ save }));
    fireEvent.click(screen.getByRole("button", { name: "Save one" }));
    fireEvent.click(screen.getByRole("button", { name: "Save my whole picture" }));
    await waitFor(() => expect(save).toHaveBeenCalled());
    window.history.replaceState(null, "", "/kids/home");
    await act(async () => finish("saved"));
    expect(currentToasts()).toHaveLength(0);
    window.history.replaceState(null, "", "/");
  });

  it("removes only the characters this person may remove", async () => {
    const lib = library();
    editor(lib);
    fireEvent.click(screen.getByRole("button", { name: "Remove one" }));
    expect(screen.getByRole("button", { name: "Remove Character 2" })).toHaveProperty("disabled", true);
    fireEvent.click(screen.getByRole("button", { name: "Remove Character 1" }));
    await waitFor(() => expect(lib.remove).toHaveBeenCalledWith("character-1"));
    expect(await screen.findByText("Removed from My characters. Pages keep it.")).toBeTruthy();
  });
});

describe("character sizes (Codex, PR #84)", () => {
  const picture = { x: 0.125, y: 0.125, width: 8.5, height: 5.65 };

  it("starts a tall, narrow cut-out inside the picture, bounded by its height", () => {
    const aspect = 1200 / 40;
    const width = initialCharacterSize(aspect, picture);
    expect(width * aspect).toBeLessThanOrEqual(picture.height);
    // A wide one is bounded by its width, a square one by the starting size.
    expect(initialCharacterSize(0.1, picture)).toBeLessThanOrEqual(picture.width / 2);
    expect(initialCharacterSize(1, picture)).toBeCloseTo(2.5);
  });

  it("lets Smaller shrink a tall character until its longest side is small, and Bigger stop at the limit", () => {
    const aspect = 30;
    let size = initialCharacterSize(aspect, picture);
    for (let i = 0; i < 20; i++) size = clampCharacterSize(size * 0.8, aspect);
    expect(size * aspect).toBeCloseTo(0.4);
    for (let i = 0; i < 40; i++) size = clampCharacterSize(size * 1.25, aspect);
    expect(size * aspect).toBeCloseTo(6);
    // Wide ones keep the width limits.
    expect(clampCharacterSize(100, 0.5)).toBe(6);
    expect(clampCharacterSize(0.01, 0.5)).toBe(0.4);
  });
});

describe("useCharacterLibrary", () => {
  const initial: CharacterTile[] = [{ id: "character-1", imageUrl: "/media/one", canRemove: true }];
  function actions(overrides: Partial<LibraryActions> = {}): LibraryActions {
    return {
      startSave: vi.fn(async () => ({ ok: true as const, characterId: "character-2", url: "/media/put" })),
      list: vi.fn(async () => ({ ok: true as const, characters: [{ id: "character-2", imageUrl: "/media/two", canRemove: true }, ...initial] })),
      remove: vi.fn(async () => ({ ok: true as const })),
      put: vi.fn(async () => true),
      load: vi.fn(async (url: string) => `blob:${url}`),
      ...overrides,
    };
  }

  it("keeps each picture as a blob: URL in the tab, fetched once", async () => {
    const a = actions();
    const { result } = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: a }));
    await waitFor(() => expect(result.current.tiles).toEqual([{ id: "character-1", src: "blob:/media/one", canRemove: true }]));
    expect(a.load).toHaveBeenCalledTimes(1);
  });

  it("saves: a signed upload URL for this page, the PNG put there, then the list reloaded", async () => {
    const a = actions();
    const { result } = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: a }));
    const png = new Blob(["png"], { type: "image/png" });
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.save(png);
    });
    expect(outcome).toBe("saved");
    expect(a.startSave).toHaveBeenCalledWith({ pageId: "page-1", byteSize: png.size });
    expect(a.put).toHaveBeenCalledWith("/media/put", png);
    expect(a.list).toHaveBeenCalledWith({ bookId: "book-a" });
    await waitFor(() => expect(result.current.tiles.map((t) => t.id)).toEqual(["character-2", "character-1"]));
  });

  it("reports a refused or failed save, and a full library without asking the server", async () => {
    const refused = actions({ startSave: vi.fn(async () => ({ ok: false as const, reason: "failed" as const })) });
    const one = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: refused }));
    await act(async () => expect(await one.result.current.save(new Blob(["x"]))).toBe("failed"));
    const badPut = actions({ put: vi.fn(async () => false) });
    const two = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: badPut }));
    await act(async () => expect(await two.result.current.save(new Blob(["x"]))).toBe("failed"));
    expect(badPut.list).not.toHaveBeenCalled();
    const full = actions();
    const three = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 1, actions: full }));
    expect(three.result.current.full).toBe(true);
    await act(async () => expect(await three.result.current.save(new Blob(["x"]))).toBe("full"));
    expect(full.startSave).not.toHaveBeenCalled();
  });

  it("removes a character from the list once the server has", async () => {
    const a = actions();
    const { result } = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: a }));
    await act(async () => expect(await result.current.remove("character-1")).toBe(true));
    expect(result.current.tiles).toEqual([]);
    const refusing = actions({ remove: vi.fn(async () => ({ ok: false as const, reason: "failed" as const })) });
    const other = renderHook(() => useCharacterLibrary({ bookId: "book-a", pageId: "page-1", initial, limit: 60, actions: refusing }));
    await act(async () => expect(await other.result.current.remove("character-1")).toBe(false));
    expect(other.result.current.tiles).toHaveLength(1);
  });
});
