// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadBackResult } from "@/lib/readBack/types";
import type { ClipPlayer } from "./ReadBackButton";

// "Hear my page" (SS-78). The endpoint and the audio player are fakes: the
// "audio" is a few synthetic bytes, never a voice, and nothing is played.

const flushPendingSaves = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves() }));

const { ReadBackButton, postReadBack } = await import("./ReadBackButton");

const label = { text: "Computer voice", kidText: "A computer is reading this." };
const audio: ReadBackResult = { ok: true, audio: new Blob([new Uint8Array([0xff, 0xfb, 1, 2])], { type: "audio/mpeg" }) };

let players: (ClipPlayer & { play: ReturnType<typeof vi.fn>; pause: ReturnType<typeof vi.fn>; url: string })[] = [];
const createPlayer = (url: string) => {
  const player = { url, play: vi.fn(async () => undefined), pause: vi.fn(), onended: null, onerror: null } as (typeof players)[number];
  players.push(player);
  return player;
};
const createObjectURL = vi.fn(() => `blob:synthetic-${players.length}`);
const revokeObjectURL = vi.fn();

function setup(result: ReadBackResult = audio) {
  const fetchAudio = vi.fn(async () => result);
  render(<ReadBackButton pageId="page-1" label={label} fetchAudio={fetchAudio} createPlayer={createPlayer} />);
  return { fetchAudio };
}

beforeEach(() => {
  players = [];
  flushPendingSaves.mockReset();
  flushPendingSaves.mockResolvedValue(true);
  createObjectURL.mockClear();
  revokeObjectURL.mockClear();
  Object.assign(URL, { createObjectURL, revokeObjectURL });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ReadBackButton (SS-78)", () => {
  it("is a large button with an icon and words, labelled as a computer voice, and asks nothing until tapped", () => {
    const { fetchAudio } = setup();
    const button = screen.getByRole("button", { name: "Hear my page" });
    expect(button.className).toContain("min-h-14");
    expect(button.className).toContain("min-w-14");
    expect(button.querySelector("svg")).toBeTruthy();
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("Computer voice");
    expect(fetchAudio).not.toHaveBeenCalled();
  });

  it("saves the page's words, asks for this page, plays the audio once and says it is reading", async () => {
    const { fetchAudio } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    expect(await screen.findByText("Reading your page…")).toBeTruthy();
    expect(flushPendingSaves).toHaveBeenCalledTimes(1);
    expect(fetchAudio).toHaveBeenCalledWith("page-1");
    expect(players).toHaveLength(1);
    expect(players[0]?.play).toHaveBeenCalledTimes(1);
    expect(screen.getByText("A computer is reading this.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Stop" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("throws the audio away when it ends: nothing is kept", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    await screen.findByText("Reading your page…");
    act(() => players[0]?.onended?.());
    expect(await screen.findByRole("button", { name: "Hear my page" })).toBeTruthy();
    expect(revokeObjectURL).toHaveBeenCalledWith(players[0]?.url);
  });

  it("Stop stops the voice and frees the audio; so does leaving the page", async () => {
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
    expect(players[0]?.pause).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Hear my page" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    await screen.findByRole("button", { name: "Stop" });
    cleanup();
    expect(players[1]?.pause).toHaveBeenCalled();
    expect(revokeObjectURL).toHaveBeenCalledTimes(2);
  });

  it("doesn't ask when the page's words couldn't be saved", async () => {
    flushPendingSaves.mockResolvedValue(false);
    const { fetchAudio } = setup();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    expect(await screen.findByText(/isn’t available right now/)).toBeTruthy();
    expect(fetchAudio).not.toHaveBeenCalled();
  });

  it("gives friendly words for an empty page, a refusal and audio that won't play; never a reason", async () => {
    setup({ ok: false, reason: "needs_words" });
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    expect(await screen.findByText(/Write a few words on your page first/)).toBeTruthy();
    cleanup();
    setup({ ok: false, reason: "unavailable" });
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    expect(await screen.findByText(/The voice isn’t available right now/)).toBeTruthy();
    expect(players).toHaveLength(0);
    cleanup();
    setup();
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    await screen.findByText("Reading your page…");
    act(() => players[0]?.onerror?.());
    expect(await screen.findByText(/The voice isn’t available right now/)).toBeTruthy();
    expect(revokeObjectURL).toHaveBeenCalled();
  });

  it("an answer that arrives after Stop is dropped, never played", async () => {
    let answer: (result: ReadBackResult) => void = () => undefined;
    const fetchAudio = vi.fn(() => new Promise<ReadBackResult>((resolve) => (answer = resolve)));
    const view = render(<ReadBackButton pageId="page-1" label={label} fetchAudio={fetchAudio} createPlayer={createPlayer} />);
    fireEvent.click(screen.getByRole("button", { name: "Hear my page" }));
    await waitFor(() => expect(fetchAudio).toHaveBeenCalled());
    view.unmount();
    await act(async () => answer(audio));
    expect(players).toHaveLength(0);
  });
});

describe("ReadBackButton with a viewer's words (SS-102)", () => {
  const words = { hear: "Hear page 4", reading: "Reading page 4…", needsWords: "This page has no words to read.", unavailable: "Synthetic unavailable words." };

  it("uses the words it is given, and sends no editor save first when told nothing is edited", async () => {
    const fetchAudio = vi.fn(async () => audio);
    render(<ReadBackButton pageId="page-4" label={label} fetchAudio={fetchAudio} createPlayer={createPlayer} words={words} flushFirst={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Hear page 4" }));
    expect(await screen.findByText("Reading page 4…")).toBeTruthy();
    expect(flushPendingSaves).not.toHaveBeenCalled();
    expect(fetchAudio).toHaveBeenCalledWith("page-4");
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  });

  it("says its own words when the voice isn't available", async () => {
    const fetchAudio = vi.fn(async (): Promise<ReadBackResult> => ({ ok: false, reason: "unavailable" }));
    render(<ReadBackButton pageId="page-4" label={label} fetchAudio={fetchAudio} createPlayer={createPlayer} words={words} flushFirst={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Hear page 4" }));
    expect(await screen.findByText("Synthetic unavailable words.")).toBeTruthy();
    expect(players).toHaveLength(0);
  });
});

describe("postReadBack", () => {
  it("posts to our own endpoint with no body and reads audio or the refusal", async () => {
    const fetchMock = vi.fn(async () => new Response(new Uint8Array([0xff, 0xfb]), { headers: { "content-type": "audio/mpeg" } }));
    vi.stubGlobal("fetch", fetchMock);
    const ok = await postReadBack("page-1");
    expect(ok.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/pages/page-1/read-back", { method: "POST", credentials: "same-origin", cache: "no-store" });

    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, reason: "needs_words" }, { status: 409 })));
    expect(await postReadBack("page-1")).toEqual({ ok: false, reason: "needs_words" });
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, reason: "rate_limited_secret_reason" }, { status: 429 })));
    expect(await postReadBack("page-1")).toEqual({ ok: false, reason: "unavailable" });
    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>oops</html>", { status: 500 })));
    expect(await postReadBack("page-1")).toEqual({ ok: false, reason: "unavailable" });
    // A 200 that isn't audio is never played.
    vi.stubGlobal("fetch", vi.fn(async () => new Response("not audio", { status: 200, headers: { "content-type": "text/plain" } })));
    expect(await postReadBack("page-1")).toEqual({ ok: false, reason: "unavailable" });
  });
});
