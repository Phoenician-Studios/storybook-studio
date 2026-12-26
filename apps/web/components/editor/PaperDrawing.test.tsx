// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/toast/Toaster";
import { currentToasts, dismissToast } from "@/lib/toast";
import { loadTestSpeller } from "@/lib/editor/test-speller";
import type { PaperDrawingTile } from "@/lib/editor/paperDrawingTypes";
import { PageEditor } from "./PageEditor";
import { paperName } from "./PaperDrawingPanel";
import { usePaperDrawings, type PaperActions, type PaperDrawingTray } from "./usePaperDrawings";

// Photos of paper drawings in the editor (SS-74): "Photo of paper" in the
// tool rail opens the panel; a photo is sent, processed, and shows only once
// image moderation passed it ("Being checked" until then); "Tidied up" is
// picked first, "As I drew it" one tap away; a checked one goes on the page
// to move and resize. Synthetic files only; jsdom has no canvas, so image
// loading is a fake.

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

function tray(overrides: Partial<PaperDrawingTray> = {}): PaperDrawingTray {
  return {
    tiles: [
      { id: "paper-2", original: null, cleaned: null, hasCleaned: true, checking: true, canRemove: true },
      { id: "paper-1", original: "blob:orig", cleaned: "blob:clean", hasCleaned: true, checking: false, canRemove: false },
    ],
    enabled: true,
    step: null,
    upload: vi.fn(async () => "sent" as const),
    remove: vi.fn(async () => true),
    ...overrides,
  };
}

function editor(paper: PaperDrawingTray) {
  const loadImage = vi.fn(async () => ({ image, aspect: 0.75 }));
  shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} paperDrawings={paper} loadImage={loadImage} />);
  return { loadImage };
}

function openPanel() {
  fireEvent.click(screen.getByRole("button", { name: /Photo of paper/ }));
}

describe("Photo of paper panel", () => {
  it("opens from the tool rail and offers a camera photo and a chosen file, PNG, JPEG or WebP only", () => {
    editor(tray());
    expect(screen.queryByRole("heading", { name: /Photo of paper/ })).toBeNull();
    openPanel();
    expect(screen.getByRole("button", { name: /Photo of paper/ }).getAttribute("aria-expanded")).toBe("true");
    const camera = screen.getByLabelText(/Take a photo/) as HTMLInputElement;
    expect(camera.type).toBe("file");
    expect(camera.getAttribute("capture")).toBe("environment");
    expect(camera.accept).toBe("image/jpeg,image/png,image/webp");
    const file = screen.getByLabelText(/Choose one/) as HTMLInputElement;
    expect(file.getAttribute("capture")).toBeNull();
  });

  it("shows a photo still being checked with an hourglass and no picture, and nothing to put on the page", () => {
    editor(tray());
    openPanel();
    const items = screen.getAllByRole("listitem");
    expect(items[0]!.textContent).toContain(paperName(0, 2));
    expect(items[0]!.textContent).toContain("Being checked");
    expect(items[0]!.querySelector("img")).toBeNull();
    expect(items[0]!.textContent).not.toContain("Put it on my page");
  });

  it("picks Tidied up first, keeps As I drew it one tap away, and puts the picked one on the page", async () => {
    const { loadImage } = editor(tray());
    openPanel();
    const tidy = screen.getByRole("radio", { name: "Tidied up" });
    const drawn = screen.getByRole("radio", { name: "As I drew it" });
    expect(tidy.getAttribute("aria-checked")).toBe("true");
    expect(drawn.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByAltText(/Paper drawing 1, tidied up/)).toBeTruthy();

    fireEvent.click(drawn);
    expect(screen.getByAltText(/Paper drawing 1, as you drew it/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Put it on my page" })));
    expect(loadImage).toHaveBeenCalledWith("blob:orig");
    // Selected: it can be moved and resized with buttons.
    expect(screen.getByRole("group", { name: "Change the selected one" })).toBeTruthy();
  });

  it("sends a photo and says what happened", async () => {
    const upload = vi.fn(async () => "sent" as const);
    editor(tray({ upload }));
    openPanel();
    const photo = new File(["synthetic"], "drawing.jpg", { type: "image/jpeg" });
    await act(async () => fireEvent.change(screen.getByLabelText(/Take a photo/), { target: { files: [photo] } }));
    expect(upload).toHaveBeenCalledWith(photo);
    expect(screen.getByText(/We’ll check it/)).toBeTruthy();
  });

  it("says nothing on the next page when sending a photo ends after the child has left (Codex, PR #165)", async () => {
    let finish: (outcome: "sent") => void = () => undefined;
    const upload = vi.fn(() => new Promise<"sent">((resolve) => (finish = resolve)));
    window.history.replaceState(null, "", "/books/book-a/pages/1");
    editor(tray({ upload }));
    openPanel();
    const photo = new File(["synthetic"], "drawing.jpg", { type: "image/jpeg" });
    await act(async () => fireEvent.change(screen.getByLabelText(/Take a photo/), { target: { files: [photo] } }));
    window.history.replaceState(null, "", "/kids/home");
    await act(async () => finish("sent"));
    expect(currentToasts()).toHaveLength(0);
    window.history.replaceState(null, "", "/");
  });

  it("says when photos aren't open yet, and offers no camera", () => {
    editor(tray({ enabled: false, tiles: [] }));
    openPanel();
    expect(screen.queryByLabelText(/Take a photo/)).toBeNull();
    expect(screen.getByText(/aren’t open yet/)).toBeTruthy();
  });

  it("removes one the person may remove", async () => {
    const remove = vi.fn(async () => true);
    editor(tray({ remove }));
    openPanel();
    fireEvent.click(screen.getByRole("button", { name: "Remove one" }));
    expect(screen.queryByRole("button", { name: "Remove Paper drawing 1" })).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove Paper drawing 2" })));
    expect(remove).toHaveBeenCalledWith("paper-2");
  });

  it("has no Photo of paper button without the tray (the preview)", () => {
    shown(<PageEditor trim="hardcover_8_5x8_5" speller={speller} />);
    expect(screen.queryByRole("button", { name: /Photo of paper/ })).toBeNull();
  });
});

describe("usePaperDrawings", () => {
  const held: PaperDrawingTile = { id: "paper-1", original: { url: null }, cleaned: { url: null }, canRemove: true };
  const passed: PaperDrawingTile = { id: "paper-1", original: { url: "/media/o" }, cleaned: { url: "/media/c" }, canRemove: true };

  function actions(overrides: Partial<PaperActions> = {}): PaperActions {
    return {
      startUpload: vi.fn(async () => ({ ok: true as const, paperDrawingId: "paper-1", url: "/media/put" })),
      process: vi.fn(async () => ({ ok: true as const, drawing: held })),
      list: vi.fn(async () => ({ ok: true as const, drawings: [held] })),
      remove: vi.fn(async () => ({ ok: true as const })),
      put: vi.fn(async () => true),
      load: vi.fn(async (url: string) => `blob:${url}`),
      ...overrides,
    };
  }

  it("sends, processes, then reloads; a held drawing loads no picture", async () => {
    const a = actions();
    const { result } = renderHook(() => usePaperDrawings({ bookId: "book-a", pageId: "page-1", initial: [], enabled: true, actions: a }));
    const photo = new File(["synthetic"], "d.png", { type: "image/png" });
    let outcome: string | undefined;
    await act(async () => {
      outcome = await result.current.upload(photo);
    });
    expect(outcome).toBe("sent");
    expect(a.startUpload).toHaveBeenCalledWith({ pageId: "page-1", contentType: "image/png", byteSize: photo.size });
    expect(a.put).toHaveBeenCalledWith("/media/put", photo, "image/png");
    expect(a.process).toHaveBeenCalledWith({ paperDrawingId: "paper-1" });
    expect(a.list).toHaveBeenCalledWith({ bookId: "book-a" });
    expect(result.current.tiles).toEqual([{ id: "paper-1", original: null, cleaned: null, hasCleaned: true, checking: true, canRemove: true }]);
    expect(a.load).not.toHaveBeenCalled();
  });

  it("loads each passed picture once into the tab", async () => {
    const a = actions();
    const { result } = renderHook(() => usePaperDrawings({ bookId: "book-a", pageId: "page-1", initial: [passed], enabled: true, actions: a }));
    await waitFor(() => expect(result.current.tiles[0]?.cleaned).toBe("blob:/media/c"));
    expect(result.current.tiles[0]).toMatchObject({ original: "blob:/media/o", checking: false });
  });

  it("refuses other file types and too-big photos before sending, and reports off and failures", async () => {
    const a = actions();
    const { result } = renderHook(() => usePaperDrawings({ bookId: "book-a", pageId: "page-1", initial: [], enabled: true, actions: a }));
    expect(await result.current.upload(new File(["<svg/>"], "x.svg", { type: "image/svg+xml" }))).toBe("wrong_type");
    expect(await result.current.upload(new File([new Uint8Array(16 * 1024 * 1024)], "big.jpg", { type: "image/jpeg" }))).toBe("too_big");
    expect(a.startUpload).not.toHaveBeenCalled();

    const off = actions({ startUpload: vi.fn(async () => ({ ok: false as const, reason: "off" as const })) });
    const two = renderHook(() => usePaperDrawings({ bookId: "book-a", pageId: "page-1", initial: [], enabled: true, actions: off }));
    let outcome: string | undefined;
    await act(async () => {
      outcome = await two.result.current.upload(new File(["x"], "d.jpg", { type: "image/jpeg" }));
    });
    expect(outcome).toBe("off");

    const broken = actions({ process: vi.fn(async () => ({ ok: false as const, reason: "failed" as const })) });
    const three = renderHook(() => usePaperDrawings({ bookId: "book-a", pageId: "page-1", initial: [], enabled: true, actions: broken }));
    await act(async () => {
      outcome = await three.result.current.upload(new File(["x"], "d.jpg", { type: "image/jpeg" }));
    });
    expect(outcome).toBe("failed");
    expect(three.result.current.step).toBeNull();
  });
});
