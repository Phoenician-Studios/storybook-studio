// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerPendingSave } from "@/lib/editor/pendingSaves";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), usePathname: () => "/books/book-a/plan" }));
const { KidBackBar } = await import("./KidBackBar");
const { MAX_SAVE_WAIT_MS } = await import("@/components/navigation/SaveFirstLink");

let unregister = () => {};
beforeEach(() => {
  vi.useFakeTimers();
  push.mockReset();
});
afterEach(() => {
  unregister();
  cleanup();
  vi.useRealTimers();
});

const tap = () => fireEvent.click(screen.getByRole("link", { name: "My books" }));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("KidBackBar", () => {
  it("goes home once the last save has landed, and once only", async () => {
    let land: (ok: boolean) => void = () => {};
    unregister = registerPendingSave(() => new Promise<boolean>((resolve) => (land = resolve)));
    render(<KidBackBar />);
    tap();
    tap();
    await pass(100);
    expect(push).not.toHaveBeenCalled();
    land(true);
    await pass(0);
    expect(push.mock.calls).toEqual([["/kids/home"]]);
  });

  it("never holds the child for a slow or a failed save", async () => {
    unregister = registerPendingSave(() => new Promise<boolean>(() => {}));
    render(<KidBackBar />);
    tap();
    await pass(MAX_SAVE_WAIT_MS);
    expect(push).toHaveBeenCalledTimes(1);
    unregister();
    unregister = registerPendingSave(() => Promise.reject(new Error("offline")));
    tap();
    await pass(0);
    expect(push).toHaveBeenCalledTimes(2);
  });
});
