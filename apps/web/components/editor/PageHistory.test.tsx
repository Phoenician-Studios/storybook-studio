// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Toaster } from "@/components/toast/Toaster";
import { afterEach, describe, expect, it, vi } from "vitest";

const restorePageVersionAction = vi.fn();
const flushPendingSaves = vi.fn();
const release = vi.fn();
vi.mock("@/lib/editor/versionActions", () => ({ restorePageVersionAction: (...args: unknown[]) => restorePageVersionAction(...args) }));
const releaseDrawing = vi.fn();
vi.mock("@/lib/editor/pendingSaves", () => ({ flushPendingSaves: () => flushPendingSaves(), lockPageWords: () => release, holdDrawingSaves: () => releaseDrawing }));

const { PageHistory } = await import("./PageHistory");

const base = { bookId: "book-a", pageId: "page-1", number: 2 };
const edit = { id: "pv-1", reason: "edit", when: "5 minutes ago", text: "The synthetic dragon flew home.", imageUrl: "/media/token-1", canRestore: true } as const;
const beforeAi = { id: "pv-2", reason: "before_ai", when: "yesterday", text: "", imageUrl: null, canRestore: false } as const;

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PageHistory (SS-76)", () => {
  it("closed, it's one big link that opens the list", () => {
    render(<PageHistory {...base} versions={null} />);
    const link = screen.getByRole("link", { name: /Earlier versions of this page/ });
    expect(link.getAttribute("href")).toBe("/books/book-a/pages/2?history=1#history");
    expect(link.className).toMatch(/min-h-14/);
  });

  it("lists each version with when, why, its words and drawing, and a restore button only where allowed", () => {
    render(<PageHistory {...base} versions={[edit, beforeAi]} />);
    expect(screen.getByText("The synthetic dragon flew home.")).toBeTruthy();
    expect(screen.getByText(/Saved while you worked · 5 minutes ago/)).toBeTruthy();
    expect(screen.getByText(/Before an AI helper changed the page · yesterday/)).toBeTruthy();
    expect(screen.getByRole("img", { name: "Your drawing in this version" }).getAttribute("src")).toBe("/media/token-1");
    expect(screen.getByText("No drawing")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Go back to this one/ })).toHaveLength(1);
    // The child's own work is never labeled as AI output.
    expect(screen.queryByText(/AI helper$/)).toBeNull();
  });

  it("says so when there's nothing yet, and shows the outcome of a restore", () => {
    render(
      <>
        <PageHistory {...base} versions={[]} outcome="ok" />
        <Toaster />
      </>,
    );
    expect(screen.getByText(/No earlier versions yet/)).toBeTruthy();
    expect(screen.getByRole("status").textContent).toMatch(/back the way it was/);
  });

  it("keeps what a grown-up will check on the page, not in a toast", () => {
    render(<PageHistory {...base} versions={[]} outcome="check" />);
    expect(screen.getByRole("status").textContent).toMatch(/a grown-up will check this page/);
  });

  it("restoring waits for unsaved work, then restores and reloads on the outcome", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    flushPendingSaves.mockResolvedValue(true);
    restorePageVersionAction.mockResolvedValue({ ok: true, personalInfo: false });
    render(<PageHistory {...base} versions={[edit]} />);
    fireEvent.click(screen.getByRole("button", { name: /Go back to this one/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringMatching(/^\/books\/book-a\/pages\/2\?history=1&restored=ok&at=\d+#history$/)));
    expect(flushPendingSaves).toHaveBeenCalled();
    expect(restorePageVersionAction).toHaveBeenCalledWith({ pageId: "page-1", versionId: "pv-1" });
    // The holds last until the page goes, so nothing lands after the restore.
    expect(release).not.toHaveBeenCalled();
    expect(releaseDrawing).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("going back twice with the same outcome loads the page each time: the address is never the one it's on (SS-248)", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    const now = vi.spyOn(Date, "now");
    flushPendingSaves.mockResolvedValue(true);
    restorePageVersionAction.mockResolvedValue({ ok: true, personalInfo: false });
    for (const at of [1000, 2000]) {
      now.mockReturnValue(at);
      render(<PageHistory {...base} versions={[edit]} />);
      fireEvent.click(screen.getByRole("button", { name: /Go back to this one/ }));
      await vi.waitFor(() => expect(assign).toHaveBeenCalledTimes(at / 1000));
      cleanup();
    }
    const urls = assign.mock.calls.map(([url]) => String(url).split("#")[0]);
    expect(new Set(urls).size).toBe(2);
    now.mockRestore();
    vi.unstubAllGlobals();
  });

  it("doesn't go back while a change hasn't saved, so it isn't lost", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    flushPendingSaves.mockResolvedValueOnce(false);
    render(<PageHistory {...base} versions={[edit]} />);
    fireEvent.click(screen.getByRole("button", { name: /Go back to this one/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/isn’t saved yet/));
    expect(restorePageVersionAction).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    expect(releaseDrawing).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("a restore that fails or throws releases the holds, says so, and can be tried again", async () => {
    const assign = vi.fn();
    vi.stubGlobal("location", { ...window.location, assign });
    flushPendingSaves.mockResolvedValue(true);
    restorePageVersionAction.mockRejectedValueOnce(new Error("network"));
    render(<PageHistory {...base} versions={[edit]} />);
    fireEvent.click(screen.getByRole("button", { name: /Go back to this one/ }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toMatch(/didn’t work/));
    expect(release).toHaveBeenCalledTimes(1);
    expect(releaseDrawing).toHaveBeenCalledTimes(1);
    expect(assign).not.toHaveBeenCalled();
    restorePageVersionAction.mockResolvedValueOnce({ ok: false, reason: "changed" });
    fireEvent.click(screen.getByRole("button", { name: /Go back to this one/ }));
    await waitFor(() => expect(assign).toHaveBeenCalledWith(expect.stringMatching(/restored=changed&at=\d+#history$/)));
    vi.unstubAllGlobals();
  });
});
