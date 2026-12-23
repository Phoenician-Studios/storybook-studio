// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { coverGeometry, planInterior, printSpecs, themes, type LayoutId } from "@storybook-studio/book-layout";
import type { SaveCoverResult, SaveCoverThemeResult } from "@/lib/cover/actions";
import { COVER_SAVE_DELAY_MS, CoverDesigner } from "./CoverDesigner";

// The cover designer (SS-91). Synthetic text only.

const initial = { title: "Pip and the Synthetic Night", backBlurb: "A made-up blurb.", dedication: "For Testgran" };
const limits = { title: 120, backBlurb: 600, dedication: 300 };

function setup(
  save = vi.fn(async (): Promise<SaveCoverResult> => ({ ok: true, personalInfo: false })),
  extra: {
    credits?: string | null;
    peopleHref?: string;
    initialThemeId?: "night_sky" | "meadow" | "sunrise" | "marigold" | "berry";
    saveTheme?: (input: { bookId: string; themeId: string }) => Promise<SaveCoverThemeResult>;
    pageLayouts?: readonly LayoutId[];
    originalArtCount?: number;
  } = {},
) {
  render(
    <CoverDesigner
      bookId="book-a"
      bookTitle="Synthetic Book Name"
      initial={initial}
      limits={limits}
      pageLayouts={extra.pageLayouts ?? ["picture_top", "spread", "picture_top"]}
      originalArtCount={extra.originalArtCount ?? 0}
      save={save}
      initialThemeId={extra.initialThemeId ?? "night_sky"}
      saveTheme={extra.saveTheme ?? (async () => ({ ok: true }))}
      credits={extra.credits === undefined ? "Story and art by Kid Synth" : extra.credits}
      peopleHref={extra.peopleHref}
    />,
  );
  return save;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("CoverDesigner", () => {
  it("shows the title on the front and the blurb then the dedication on the back, with browser spellcheck and autocorrect off", () => {
    setup();
    expect(screen.getByTestId("front-title").textContent).toBe(initial.title);
    expect(screen.getByTestId("back-cover-text").textContent).toBe(`${initial.backBlurb}\n\n${initial.dedication}`);
    expect(screen.queryByTestId("dedication-page")).toBeNull();
    for (const name of ["Title", "Back-cover blurb", "Dedication"]) {
      const field = screen.getByLabelText(name);
      expect(field.getAttribute("spellcheck")).toBe("false");
      expect(field.getAttribute("autocorrect")).toBe("off");
      expect(field.getAttribute("autocapitalize")).toBe("off");
      expect(field.getAttribute("data-gramm")).toBe("false");
    }
  });

  it("lays out back, spine and front, and puts the title on the spine only when it is wide enough", () => {
    setup();
    const spread = screen.getByTestId("cover-spread");
    expect([...spread.querySelectorAll("[data-panel]")].map((el) => el.getAttribute("data-panel"))).toEqual(["back", "spine", "front"]);
    // With the interim specs the hardcover's spine is wide enough; the softcover's isn't.
    expect(screen.queryByTestId("spine-title")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Softcover/ }));
    expect(screen.queryByTestId("spine-title")).toBeNull();
  });

  // SS-201: print adds the "Original art" spread (and an alignment blank when needed) before the keepsakes,
  // so the spine counts it. A book long enough to pass the minimum page count, where the pages show.
  it("counts the Original art spread in the spine, as print does", () => {
    const layouts: LayoutId[] = Array.from({ length: 24 }, () => "picture_top");
    const spec = printSpecs.hardcover_8_5x8_5;
    // The browser keeps four decimals of a percentage.
    const spineShare = () => Number.parseFloat((screen.getByTestId("cover-spread").querySelector('[data-panel="spine"]') as HTMLElement).style.width);
    const expectedShare = (originalArt: number) => {
      const g = coverGeometry(spec, planInterior(layouts.map((layout) => ({ layout })), spec, { originalArt }).pages.length);
      return (g.spineBox.width / g.sheetBox.width) * 100;
    };

    setup(undefined, { pageLayouts: layouts });
    const without = spineShare();
    expect(without).toBeCloseTo(expectedShare(0), 3);
    cleanup();

    setup(undefined, { pageLayouts: layouts, originalArtCount: 2 });
    expect(spineShare()).toBeCloseTo(expectedShare(2), 3);
    expect(spineShare()).toBeGreaterThan(without);
  });

  it("changes the preview's theme", () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Berry" }));
    expect(screen.getByRole("button", { name: "Berry" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("cover-spread").style.background).toBe("rgb(140, 47, 90)");
    expect(themes.berry.coverColor).toBe("#8C2F5A");
  });

  it("saves the words as typed, once typing pauses, with the latest text", async () => {
    const save = setup();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pip teh" } });
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pip teh Brave " } });
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole("status").textContent).toBe("Saving…");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COVER_SAVE_DELAY_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ bookId: "book-a", ...initial, title: "Pip teh Brave " });
    expect(screen.getByRole("status").textContent).toBe("Saved");
  });

  it("lets the way home wait for the words to land (SS-218)", async () => {
    let land: (result: SaveCoverResult) => void = () => {};
    const save = setup(vi.fn(() => new Promise<SaveCoverResult>((resolve) => (land = resolve))));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Synthetic" } });
    let landed: boolean | undefined;
    await act(async () => void flushPendingSaves().then((ok) => (landed = ok)));
    expect(save).toHaveBeenCalledTimes(1);
    expect(landed).toBeUndefined();
    await act(async () => land({ ok: true, personalInfo: false }));
    expect(landed).toBe(true);
  });

  it("shows the gentle prompt when the filter finds personal information, and keeps the words", async () => {
    setup(vi.fn(async (): Promise<SaveCoverResult> => ({ ok: true, personalInfo: true })));
    fireEvent.change(screen.getByLabelText("Dedication"), { target: { value: "Call 555-010-0199" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COVER_SAVE_DELAY_MS);
    });
    expect(screen.getByText("Keep it private")).not.toBeNull();
    expect((screen.getByLabelText("Dedication") as HTMLTextAreaElement).value).toBe("Call 555-010-0199");
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    expect(screen.queryByText("Keep it private")).toBeNull();
  });

  it("says when a save failed", async () => {
    setup(vi.fn(async (): Promise<SaveCoverResult> => ({ ok: false, reason: "failed" })));
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pip" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(COVER_SAVE_DELAY_MS);
    });
    expect(screen.getAllByRole("status").some((el) => el.textContent?.startsWith("Not saved yet"))).toBe(true);
  });

  it("asks before the tab closes while a save is waiting or running, and sends it at once", async () => {
    let finish: (r: SaveCoverResult) => void = () => undefined;
    const save = setup(vi.fn(() => new Promise<SaveCoverResult>((resolve) => (finish = resolve))));
    const unload = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(unload()).toBe(false);
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Pip" } });
    expect(unload()).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    // Still running: keep asking.
    expect(unload()).toBe(true);
    await act(async () => {
      finish({ ok: true, personalInfo: false });
      await Promise.resolve();
    });
    expect(unload()).toBe(false);
  });

  it("sizes the cover text from the print typography, relative to the sheet", async () => {
    const { COVER_TYPE } = await import("@storybook-studio/book-layout");
    setup();
    const title = screen.getByTestId("front-title");
    expect(title.style.textAlign === "center" || title.className.includes("text-center")).toBe(true);
    expect(title.style.lineHeight).toBe(String(COVER_TYPE.title.lineHeight));
    expect(title.style.fontSize).toMatch(/cqi$/);
    expect(screen.getByTestId("back-cover-text").style.lineHeight).toBe(String(COVER_TYPE.backText.lineHeight));
  });

  it("previews the book's name when the cover title is cleared, as print does, and keeps the field empty", () => {
    setup();
    expect(screen.queryByTestId("title-fallback")).toBeNull();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "" } });
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    expect(screen.getByTestId("front-title").textContent).toBe("Synthetic Book Name");
    expect(screen.getByTestId("title-fallback")).not.toBeNull();
  });

  describe("authors (SS-92)", () => {
    it("shows the credit from page credits, locked, on the front under the title and beside it", () => {
      setup(undefined, { credits: "Story by Kid Synth · Pictures by Kid Synth and A grown-up · polished with AI helpers" });
      const line = "Story by Kid Synth · Pictures by Kid Synth and A grown-up · polished with AI helpers";
      expect(screen.getByTestId("cover-credits").textContent).toContain(line);
      expect(screen.getByTestId("front-byline").textContent).toBe(line);
      expect(screen.getByRole("img", { name: "Locked" })).toBeTruthy();
      // No field to type a credit into.
      expect(screen.queryByLabelText(/author/i, { selector: "input, textarea" })).toBeNull();
    });

    it("links the parent to where pages are given to someone else; a child is told a grown-up does it", () => {
      setup(undefined, { peopleHref: "/books/book-a/people" });
      expect(screen.getByRole("link", { name: "give a page to someone else" }).getAttribute("href")).toBe("/books/book-a/people");
      cleanup();
      setup();
      expect(screen.queryByRole("link", { name: "give a page to someone else" })).toBeNull();
      expect(screen.getByText(/a grown-up gives a page to someone else/)).toBeTruthy();
    });

    it("prints no byline while no page is credited", () => {
      setup(undefined, { credits: null });
      expect(screen.queryByTestId("front-byline")).toBeNull();
    });
  });
});

describe("CoverDesigner theme (SS-200)", () => {
  it("opens on the saved theme and saves a new pick at once, as the book's theme", async () => {
    const saveTheme = vi.fn(async (): Promise<SaveCoverThemeResult> => ({ ok: true }));
    setup(undefined, { initialThemeId: "meadow", saveTheme });
    expect(screen.getByRole("button", { name: "Meadow" }).getAttribute("aria-pressed")).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Berry" }));
    });
    expect(saveTheme).toHaveBeenCalledWith({ bookId: "book-a", themeId: "berry" });
    expect(screen.getByRole("button", { name: "Berry" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.queryByText(/The theme didn’t save/)).toBeNull();
  });

  it("saves one pick at a time and ends on the latest", async () => {
    let release: () => void = () => undefined;
    const saveTheme = vi.fn(
      (input: { bookId: string; themeId: string }) =>
        new Promise<SaveCoverThemeResult>((resolve) => {
          release = () => resolve({ ok: true });
          void input;
        }),
    );
    setup(undefined, { saveTheme });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Meadow" }));
      fireEvent.click(screen.getByRole("button", { name: "Sunrise" }));
      fireEvent.click(screen.getByRole("button", { name: "Berry" }));
    });
    expect(saveTheme).toHaveBeenCalledTimes(1);
    await act(async () => release());
    await act(async () => release());
    expect(saveTheme.mock.calls.map(([input]) => input.themeId)).toEqual(["meadow", "berry"]);
  });

  it("says so when the theme didn't save, and the next tap tries again", async () => {
    const saveTheme = vi.fn(async (): Promise<SaveCoverThemeResult> => ({ ok: false, reason: "failed" }));
    setup(undefined, { saveTheme });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Marigold" }));
    });
    expect(screen.getByText("The theme didn’t save. Tap it again to try once more.")).toBeTruthy();
    saveTheme.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Marigold" }));
    });
    expect(saveTheme).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/The theme didn’t save/)).toBeNull();
  });
});
