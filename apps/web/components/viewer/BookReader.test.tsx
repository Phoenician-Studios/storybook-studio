// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClipPlayer } from "@/components/editor/ReadBackButton";
import type { FlipbookPageView } from "@/components/preview/flipbookTypes";
import type { ReadBackResult } from "@/lib/readBack/types";

// The web flipbook viewer (SS-102): the flipbook plus optional read-aloud per
// page. The endpoint and the player are fakes; the "audio" is a few synthetic
// bytes, never a voice. Synthetic data only.

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: () => undefined }) }));
const { BookReader, listenable } = await import("./BookReader");

const label = { text: "Computer voice", kidText: "A computer is reading this." };
const audio: ReadBackResult = { ok: true, audio: new Blob([new Uint8Array([0xff, 0xfb, 1, 2])], { type: "audio/mpeg" }) };

const pages: FlipbookPageView[] = [
  { number: 1, kind: "story", pageId: "page-1", layout: "picture_top", part: "whole", text: "Synthetic page one.", imageUrl: "/media/one", aiLabel: null },
  { number: 2, kind: "story", pageId: "page-2", layout: "spread", part: "left", text: "Synthetic spread words.", imageUrl: null, aiLabel: null },
  { number: 3, kind: "story", pageId: "page-2", layout: "spread", part: "right", text: "Synthetic spread words.", imageUrl: null, aiLabel: null },
  { number: 4, kind: "story", pageId: "page-3", layout: "text_only", part: "whole", text: "Synthetic page four.", imageUrl: null, aiLabel: null },
  { number: 5, kind: "story", pageId: "page-4", layout: "full_bleed", part: "whole", text: "   ", imageUrl: null, aiLabel: null },
  { number: 6, kind: "keepsake", keepsake: "about_the_author", content: null },
  { number: 7, kind: "keepsake", keepsake: "copyright", content: null },
];
const everyPage = ["page-1", "page-2", "page-3", "page-4"];

let players: (ClipPlayer & { pause: ReturnType<typeof vi.fn> })[] = [];
const createPlayer = () => {
  const player = { play: vi.fn(async () => undefined), pause: vi.fn(), onended: null, onerror: null } as (typeof players)[number];
  players.push(player);
  return player;
};

beforeEach(() => {
  players = [];
  Object.assign(URL, { createObjectURL: vi.fn(() => "blob:synthetic"), revokeObjectURL: vi.fn() });
  // Reduced motion: pages change at once.
  vi.stubGlobal("matchMedia", vi.fn().mockImplementation(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const next = () => fireEvent.click(screen.getByRole("button", { name: "Next pages" }));

describe("BookReader (SS-102)", () => {
  it("shows the flipbook and no read-aloud control when the server didn't offer it", () => {
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={null} />);
    expect(screen.getByRole("region", { name: /Flipbook/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Hear/ })).toBeNull();
    expect(screen.queryByText("Computer voice")).toBeNull();
  });

  it("offers one labelled, kid-sized button per open story page, and plays nothing until it is tapped", () => {
    const fetchAudio = vi.fn(async () => audio);
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={{ label, pageIds: everyPage }} fetchAudio={fetchAudio} createPlayer={createPlayer} />);
    const button = screen.getByRole("button", { name: "Hear page 1" });
    expect(button.className).toContain("min-h-14");
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("Computer voice");
    expect(fetchAudio).not.toHaveBeenCalled();
    expect(players).toHaveLength(0);
  });

  it("asks for the open page by its ID only, and a spread is one page to hear", async () => {
    const fetchAudio = vi.fn(async () => audio);
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={{ label, pageIds: everyPage }} fetchAudio={fetchAudio} createPlayer={createPlayer} />);
    next();
    expect(screen.queryByRole("button", { name: "Hear page 1" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Hear pages 2–3" }));
    expect(await screen.findByText("Reading pages 2–3…")).toBeTruthy();
    expect(fetchAudio.mock.calls).toEqual([["page-2"]]);
  });

  it("stops the voice when the page turns", async () => {
    const fetchAudio = vi.fn(async () => audio);
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={{ label, pageIds: everyPage }} fetchAudio={fetchAudio} createPlayer={createPlayer} />);
    fireEvent.click(screen.getByRole("button", { name: "Hear page 1" }));
    await screen.findByText("Reading page 1…");
    next();
    await waitFor(() => expect(players[0]?.pause).toHaveBeenCalled());
    expect(screen.queryByText("Reading page 1…")).toBeNull();
  });

  it("offers nothing on a page without words, a page the reader may not hear, or the keepsake pages", () => {
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={{ label, pageIds: ["page-1", "page-4"] }} createPlayer={createPlayer} />);
    next(); // pages 2–3: not in the reader's list
    expect(screen.queryByRole("button", { name: /^Hear/ })).toBeNull();
    next(); // pages 4–5: page 4 not allowed, page 5 has no words
    expect(screen.queryByRole("button", { name: /^Hear/ })).toBeNull();
    next(); // the keepsake pages
    expect(screen.queryByRole("button", { name: /^Hear/ })).toBeNull();
  });

  it("has no likes, counts, comments or sharing controls", () => {
    render(<BookReader trim="hardcover_8_5x8_5" pages={pages} picturesExpireInMs={null} readAloud={{ label, pageIds: everyPage }} createPlayer={createPlayer} />);
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent ?? "");
    expect(names.sort()).toEqual(["Hear page 1", "Next pages", "Previous pages"]);
    expect(document.body.textContent).not.toMatch(/like|comment|share|views/i);
  });
});

describe("listenable", () => {
  it("lists each open story page with words once, with the printed pages it covers", () => {
    expect(listenable(pages, [2, 3], everyPage)).toEqual([{ pageId: "page-2", numbers: [2, 3] }]);
    expect(listenable(pages, [4, 5], everyPage)).toEqual([{ pageId: "page-3", numbers: [4] }]);
    expect(listenable(pages, [6, 7], everyPage)).toEqual([]);
    expect(listenable(pages, [1], [])).toEqual([]);
  });
});
