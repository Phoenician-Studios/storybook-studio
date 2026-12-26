// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentToasts, dismissToast, maxToasts, showToast, toastDurationMs, toastsForThisPage } from "@/lib/toast";
import { FlashToast } from "./FlashToast";
import { expectAnswer, ShowOnce } from "./ShowOnce";
import { Toaster } from "./Toaster";

const nav = vi.hoisted(() => ({ pathname: "/family" }));
vi.mock("next/navigation", () => ({ usePathname: () => nav.pathname }));

const goTo = (path: string) => {
  window.history.replaceState(null, "", path);
  nav.pathname = window.location.pathname;
};

beforeEach(() => {
  vi.useFakeTimers();
  goTo("/family");
});
afterEach(() => {
  cleanup();
  for (const t of currentToasts()) dismissToast(t.id);
  vi.useRealTimers();
});

const show = (input: Parameters<typeof showToast>[0]) => act(() => showToast(input));
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe("Toaster", () => {
  it("has its live regions on the page before any toast, and puts each tone in its own", () => {
    render(<Toaster />);
    const status = screen.getByRole("status");
    const alert = screen.getByRole("alert");
    show({ message: "Saved." });
    show({ message: "That didn’t work.", tone: "error" });
    expect(status.textContent).toBe("Saved.");
    expect(alert.textContent).toBe("That didn’t work.");
  });

  it("closes a success by itself, and keeps a failure until it is closed", () => {
    render(<Toaster />);
    show({ message: "Saved." });
    show({ message: "That didn’t work.", tone: "error" });
    wait(toastDurationMs("Saved."));
    expect(screen.queryByText("Saved.")).toBeNull();
    wait(600_000);
    fireEvent.click(screen.getByRole("button", { name: "Close this message" }));
    expect(screen.queryByText("That didn’t work.")).toBeNull();
  });

  it("waits while someone is on its buttons, and never takes focus itself", () => {
    render(<Toaster />);
    show({ message: "Saved." });
    expect(document.activeElement).toBe(document.body);
    const close = screen.getByRole("button", { name: "Close this message" });
    act(() => close.focus());
    wait(60_000);
    expect(screen.getByText("Saved.")).toBeTruthy();
    act(() => close.blur());
    wait(toastDurationMs("Saved."));
    expect(screen.queryByText("Saved.")).toBeNull();
  });

  it("gives longer messages longer", () => {
    expect(toastDurationMs("x".repeat(120))).toBeGreaterThan(toastDurationMs("Saved."));
  });

  it("replaces a toast on the same topic, and shows only the latest few", () => {
    render(<Toaster />);
    show({ topic: "copy", message: "Couldn’t copy.", tone: "error" });
    show({ topic: "copy", message: "Copied." });
    expect(screen.queryByText("Couldn’t copy.")).toBeNull();
    for (let i = 0; i < maxToasts; i++) show({ message: `Message ${i}` });
    expect(screen.queryByText("Copied.")).toBeNull();
    expect(currentToasts()).toHaveLength(maxToasts);
  });

  it("drops a page's toasts when the person leaves it, so a parent's never shows on a child's screen", () => {
    const { rerender } = render(<Toaster />);
    show({ message: "We couldn’t turn that link off.", tone: "error" });
    goTo("/kids");
    rerender(<Toaster hearIt />);
    expect(screen.queryByText("We couldn’t turn that link off.")).toBeNull();
  });

  it("drops what slow work says after the person has left its page, and leaves the new page's toasts alone", () => {
    const toasts = toastsForThisPage();
    toasts.show({ topic: "paper", message: "Got it!" });
    expect(currentToasts().map((t) => t.message)).toEqual(["Got it!"]);
    goTo("/kids");
    showToast({ topic: "paper", message: "New page." });
    toasts.show({ topic: "paper", message: "Too late." });
    toasts.clear("paper");
    expect(currentToasts().map((t) => t.message)).toEqual(["New page."]);
  });
});

describe("FlashToast", () => {
  const flash = (answer: string) => <ShowOnce answer={answer} topic="saved" message="Saved." tone="success" />;
  const closeAll = () => {
    for (const t of currentToasts()) dismissToast(t.id);
  };

  it("shows once, leaves the address alone, and stays quiet when the router shows the page again", () => {
    goTo("/settings/privacy?saved=1#privacy");
    const { unmount } = render(flash("a1"));
    expect(currentToasts().map((t) => t.message)).toEqual(["Saved."]);
    expect(window.location.search + window.location.hash).toBe("?saved=1#privacy");
    closeAll();
    unmount();
    render(flash("a1"));
    expect(currentToasts()).toHaveLength(0);
  });

  it("shows again after a form is sent, and not when the page only refreshes itself", () => {
    const { rerender } = render(flash("b1"));
    closeAll();
    rerender(flash("b2"));
    expect(currentToasts()).toHaveLength(0);
    act(() => void document.body.dispatchEvent(new Event("submit", { bubbles: true })));
    rerender(flash("b3"));
    expect(currentToasts()).toHaveLength(1);
  });

  it("takes the last answer away when a form is sent, so a failure doesn't stay beside a retry that worked (Codex, PR #165)", () => {
    render(<ShowOnce answer="e1" topic="turn" message="That didn’t work." tone="error" />);
    act(() => showToast({ topic: "copy-link", message: "Copied." }));
    expect(currentToasts()).toHaveLength(2);
    act(() => void document.body.dispatchEvent(new Event("submit", { bubbles: true })));
    expect(currentToasts().map((t) => t.message)).toEqual(["Copied."]);
  });

  it("shows again after a button that says it expects an answer (Codex, PR #165)", () => {
    const { rerender } = render(flash("d1"));
    closeAll();
    expectAnswer();
    rerender(flash("d2"));
    expect(currentToasts()).toHaveLength(1);
    closeAll();
    rerender(flash("d3"));
    expect(currentToasts()).toHaveLength(0);
  });

  it("stays quiet when the page is reloaded with the outcome still in its address, until something new happens", async () => {
    goTo("/settings/privacy?saved=1");
    vi.stubGlobal("performance", { getEntriesByType: () => [{ type: "reload", name: window.location.href }] });
    vi.resetModules();
    const { ShowOnce: Fresh } = await import("./ShowOnce");
    const toasts = await import("@/lib/toast");
    const fresh = (answer: string) => <Fresh answer={answer} topic="saved" message="Saved." tone="success" />;
    const { rerender } = render(fresh("c1"));
    expect(toasts.currentToasts()).toHaveLength(0);
    act(() => void document.body.dispatchEvent(new Event("submit", { bubbles: true })));
    rerender(fresh("c2"));
    expect(toasts.currentToasts()).toHaveLength(1);
    vi.unstubAllGlobals();
  });

  it("puts the message on the page for a browser without JavaScript", () => {
    expect(renderToStaticMarkup(<FlashToast topic="saved" message="Saved." />)).toMatch(/<noscript>.*Saved\..*<\/noscript>/);
  });
});
