// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AiHelperLabel } from "./AiHelperLabel";
import { AiPictureOverlay } from "./AiPictureOverlay";
import { AiVersionPicker } from "./AiVersionPicker";
import type { PagePictureView } from "./types";

// SS-86: "Keep my drawing" is selected whenever the picker opens, AI
// versions are only offered, every one is labelled, and undo is one tap.
// Synthetic names and URLs only.

afterEach(cleanup);

const label = { text: "AI helper", kidText: "A computer helped with this." };
const picture = (shownVersionId: string | null = null): PagePictureView => ({
  pageId: "page-1",
  originalImageUrl: "/media/original-token",
  shownVersionId,
  versions: [
    { id: "v1", name: "Version 1", imageUrl: "/media/v1-token", feature: "magic_polish", inBook: shownVersionId === "v1", label },
    { id: "v2", name: "Version 2", imageUrl: "/media/v2-token", feature: "magic_polish", inBook: shownVersionId === "v2", label },
  ],
});

describe("AiVersionPicker", () => {
  it("page pictures (SS-237) on a page with no drawing: opens on no picture, and never claims a drawing", () => {
    const onConfirm = vi.fn();
    render(<AiVersionPicker picture={{ ...picture(), originalImageUrl: null }} madeFrom="words" madeBy="Mia" onConfirm={onConfirm} />);
    expect((screen.getByRole("radio", { name: /No picture for now/ }) as HTMLInputElement).checked).toBe(true);
    expect(screen.queryByText("Made by Mia")).toBeNull();
    expect(screen.getAllByAltText(/made by a computer from your words/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Leave the picture out" }));
    expect(onConfirm).toHaveBeenCalledWith(null);
  });

  it("opens with Keep my drawing selected and no AI version pre-selected", () => {
    render(<AiVersionPicker picture={picture()} madeFrom="drawing" madeBy="Kid A" onConfirm={() => {}} />);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios).toHaveLength(3);
    expect(radios.map((r) => r.checked)).toEqual([true, false, false]);
    expect(screen.getByRole("radio", { name: /Keep my drawing/ })).toHaveProperty("checked", true);
    expect(screen.getByRole("button", { name: "Use my drawing" })).toBeTruthy();
  });

  it("still opens on the original when an AI version is in the book now", () => {
    render(<AiVersionPicker picture={picture("v2")} madeFrom="drawing" madeBy="Kid A" onConfirm={() => {}} />);
    expect(screen.getByRole("radio", { name: /Keep my drawing/ })).toHaveProperty("checked", true);
    expect(screen.getByText("In your book now")).toBeTruthy();
  });

  it("labels every AI version, and never the child's original", () => {
    render(<AiVersionPicker picture={picture()} madeFrom="drawing" madeBy="Kid A" onConfirm={() => {}} />);
    for (const choice of screen.getAllByTestId("choice-ai")) expect(within(choice).getByTestId("ai-helper-label").textContent).toContain("AI helper");
    const original = screen.getByTestId("choice-original");
    expect(within(original).queryByTestId("ai-helper-label")).toBeNull();
    expect(within(original).getByText("Made by Kid A")).toBeTruthy();
    expect(within(original).getByText("Always kept")).toBeTruthy();
  });

  it("confirms the child's pick: an AI version only after they choose it, the original otherwise", () => {
    const onConfirm = vi.fn();
    render(<AiVersionPicker picture={picture()} madeFrom="drawing" madeBy="Kid A" onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Use my drawing" }));
    expect(onConfirm).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("radio", { name: /Version 2/ }));
    fireEvent.click(screen.getByRole("button", { name: "Put this one in my book" }));
    expect(onConfirm).toHaveBeenLastCalledWith("v2");
  });
});

describe("AiHelperLabel", () => {
  it("shows an icon and the words, never color alone, and gives screen readers the kid text", () => {
    render(<AiHelperLabel label={label} />);
    const chip = screen.getByTestId("ai-helper-label");
    expect(chip.textContent).toContain("AI helper");
    expect(chip.textContent).toContain("A computer helped with this.");
    expect(chip.querySelector("svg[aria-hidden='true']")).not.toBeNull();
  });
});

describe("AiPictureOverlay", () => {
  it("shows the AI picture with its label and a one-tap undo back to the child's drawing", () => {
    const onKeepOriginal = vi.fn();
    render(<AiPictureOverlay imageUrl="/media/v1-token" label={label} onKeepOriginal={onKeepOriginal} />);
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("A computer helped with this.");
    fireEvent.click(screen.getByRole("button", { name: "Use my drawing" }));
    expect(onKeepOriginal).toHaveBeenCalledTimes(1);
  });

  it("disables undo while it is saving", () => {
    render(<AiPictureOverlay imageUrl="/media/v1-token" label={label} busy onKeepOriginal={() => {}} />);
    expect(screen.getByRole("button", { name: "Use my drawing" })).toHaveProperty("disabled", true);
  });
});
