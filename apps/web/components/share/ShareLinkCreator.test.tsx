// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/toast/Toaster";
import type { CreateShareLinkState } from "@/lib/share/types";

// The new-link step (SS-103): the link shows once, in the browser only, and
// stays on screen while the page behind it goes back to the PIN step.

const action = vi.fn<(previous: CreateShareLinkState, data: FormData) => Promise<CreateShareLinkState>>();
vi.mock("@/lib/share/actions", () => ({ createShareLinkAction: (previous: CreateShareLinkState, data: FormData) => action(previous, data) }));
const { ShareLinkCreator } = await import("./ShareLinkCreator");

const creator = (canCreate: boolean) => (
  <ShareLinkCreator bookId="book-a" canCreate={canCreate} shownNotedPictures={["noted-1"]} days={7}>
    <p>PIN step</p>
  </ShareLinkCreator>
);
const press = () => {
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Make a link for 7 days" }));
};

afterEach(() => {
  cleanup();
  action.mockReset();
});

describe("ShareLinkCreator", () => {
  it("shows the new link once, keeps it while the PIN step comes back, and forgets it on Done", async () => {
    action.mockResolvedValue({ kind: "made", path: "/share/synthetic-secret", expiresOn: "2026-12-29T00:00:00.000Z" });
    const { rerender } = render(creator(true));
    press();
    const link = await screen.findByLabelText<HTMLInputElement>("Link to send");
    expect(link.value).toBe(`${window.location.origin}/share/synthetic-secret`);
    expect(screen.getByText(/December 29, 2026/)).toBeTruthy();
    const sent = action.mock.calls[0]![1];
    expect([sent.get("bookId"), sent.get("ownWork"), sent.getAll("notedPicture")]).toEqual(["book-a", "yes", ["noted-1"]]);

    rerender(creator(false));
    expect(screen.getByLabelText("Link to send")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Done" }));
    expect(screen.queryByLabelText("Link to send")).toBeNull();
    expect(screen.getByText("PIN step")).toBeTruthy();
  });

  it("copies the link, and says so when it can't", async () => {
    action.mockResolvedValue({ kind: "made", path: "/share/synthetic-secret", expiresOn: "2026-12-29T00:00:00.000Z" });
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(
      <>
        {creator(true)}
        <Toaster />
      </>,
    );
    press();
    fireEvent.click(await screen.findByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("Copied.")).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/share/synthetic-secret`);
    writeText.mockRejectedValue(new Error("synthetic"));
    fireEvent.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText(/Couldn’t copy/)).toBeTruthy();
    // The link is only on this page, never in a toast.
    expect(screen.getByText(/Couldn’t copy/).textContent).not.toContain("/share/");
  });

  it("says why a link couldn't be made, and offers no form until one can be", async () => {
    action.mockResolvedValue({ kind: "problem", reason: "pictures" });
    const { rerender } = render(creator(true));
    press();
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("safety check"));
    rerender(creator(false));
    expect(screen.queryByRole("button", { name: /Make a link/ })).toBeNull();
    expect(screen.getByText("PIN step")).toBeTruthy();
  });
});
