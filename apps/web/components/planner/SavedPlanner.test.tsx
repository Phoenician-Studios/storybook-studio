// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushPendingSaves } from "@/lib/editor/pendingSaves";
import { isPageOutdated, resetOutdatedPage } from "@/lib/outdatedPage";
import { juniorCards } from "@/lib/planner/junior-cards";
import type { PlannerPlan } from "@/lib/planner/plans";
import { answer, emptyJuniorPlan } from "@/lib/planner/story-plan";
import type { SavePlanResult } from "@/lib/planner/actions";

// The server action module is replaced: these tests pass their own `save`.
vi.mock("@/lib/planner/actions", () => ({ saveStoryPlanAction: vi.fn(), makeOutlinePagesAction: vi.fn() }));
vi.mock("@/lib/pageIdeas/actions", () => ({ loadPageIdeasAction: vi.fn(async () => null), askPageIdeasAction: vi.fn(), choosePageIdeasAction: vi.fn() }));
vi.mock("@/lib/storylines/actions", () => ({ askStorylinesAction: vi.fn() }));
const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

const { SavedPlanner, SAVE_DELAY_MS } = await import("./SavedPlanner");

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const status = () => screen.getByRole("status").textContent;

function deferred() {
  let resolve: (r: SavePlanResult) => void = () => {};
  const promise = new Promise<SavePlanResult>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe("SavedPlanner", () => {
  it("says the page is outdated when a deploy has replaced the save action (SS-227)", async () => {
    const save = vi.fn(async () => Promise.reject(new UnrecognizedActionError("gone")));
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    expect(status()).toContain("Not saved yet");
    expect(isPageOutdated()).toBe(true);
    resetOutdatedPage();
  });

  it("saves the plan for this book once the child pauses", async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    expect(status()).toBe("Saved");
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    expect(status()).toBe("Saving…");
    expect(save).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledWith({ bookId: "book-a", plan: { structure: "junior_spine", answers: { hero: { kind: "choice", choiceId: "robot" } } } });
    expect(status()).toBe("Saved");
  });

  it("runs one save at a time and always finishes with the latest plan", async () => {
    const first = deferred();
    const plans: PlannerPlan[] = [];
    const save = vi.fn(({ plan }: { plan: PlannerPlan }) => {
      plans.push(plan);
      return plans.length === 1 ? first.promise : Promise.resolve({ ok: true } as const);
    });
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    fireEvent.click(screen.getByRole("button", { name: "Write my own idea" }));
    fireEvent.change(screen.getByLabelText("My own idea"), { target: { value: "Zib" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      first.resolve({ ok: true });
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(plans[1]?.answers).toMatchObject({ hero: { kind: "typed", text: "Zib" } });
    expect((plans[1]?.answers as Record<string, unknown>).hero).toEqual({ kind: "typed", text: "Zib" });
    expect(status()).toBe("Saved");
  });

  it("says when a save fails and keeps the answers on screen", async () => {
    const save = vi.fn(async () => ({ ok: false, reason: "failed" }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    expect(status()).toMatch(/Not saved yet/);
    expect(screen.getByRole("button", { name: "A robot" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("sends a waiting save at once when the tab is hidden or the page is left", async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    visibility.mockRestore();
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    fireEvent.click(screen.getByRole("button", { name: "Write my own idea" }));
    fireEvent.change(screen.getByLabelText("My own idea"), { target: { value: "Zib" } });
    window.dispatchEvent(new Event("pagehide"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenLastCalledWith({ bookId: "book-a", plan: { structure: "junior_spine", answers: { hero: { kind: "typed", text: "Zib" } } } });
  });

  it("shows the result of a save sent when the tab was hidden", async () => {
    const save = vi.fn(async () => ({ ok: false, reason: "failed" }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    visibility.mockRestore();
    expect(status()).toMatch(/Not saved yet/);
    save.mockResolvedValue({ ok: true } as never);
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status()).toMatch(/Not saved yet/);
    fireEvent.click(screen.getByRole("button", { name: "A brave cat" }));
    await act(async () => {
      window.dispatchEvent(new Event("pagehide"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(status()).toBe("Saved");
  });

  it("asks before the tab closes only while a save is waiting", async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    const leave = () => {
      const event = new Event("beforeunload", { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(leave()).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    expect(leave()).toBe(true);
    expect(save).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(leave()).toBe(false);
  });

  it("keeps the made pages when the child goes back to a card and returns to the summary", async () => {
    let complete = emptyJuniorPlan;
    for (const card of juniorCards) complete = answer(complete, card.step, { kind: "choice", choiceId: card.choices[0]!.id });
    const makePages = vi.fn(async () => ({ ok: true, storyPages: 16 }) as const);
    render(<SavedPlanner bookId="book-a" initialPlan={complete} save={vi.fn(async () => ({ ok: true }) as const)} makePages={makePages} />);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Make my pages" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("heading", { name: "Your 16 pages are ready" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Change ending" }));
    fireEvent.click(screen.getByRole("button", { name: /^See my story plan/ }));
    expect(screen.getByRole("heading", { name: "Your 16 pages are ready" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Make my pages" })).toBeNull();
    expect(makePages).toHaveBeenCalledTimes(1);
  });

  it("sends a plan whose save failed again when the author moves on, without another change (Codex, PR #166)", async () => {
    let complete = emptyJuniorPlan;
    for (const card of juniorCards) complete = answer(complete, card.step, { kind: "choice", choiceId: card.choices[0]!.id });
    const save = vi.fn<(input: { plan: PlannerPlan }) => Promise<SavePlanResult>>().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ ok: true });
    render(<SavedPlanner bookId="book-a" initialPlan={complete} pageCount={16} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "Change hero" }));
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SAVE_DELAY_MS);
    });
    expect(status()).toContain("Not saved yet");
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Save and go to page 1" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1]?.[0].plan).toEqual(save.mock.calls[0]?.[0].plan);
    expect(push).toHaveBeenCalledWith("/books/book-a/pages/1");
    // It landed: nothing is left to send again.
    expect(await flushPendingSaves()).toBe(true);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("lets the way home wait for the answers to land, and says when they didn't (SS-218)", async () => {
    const results: ((result: SavePlanResult) => void)[] = [];
    const save = vi.fn(() => new Promise<SavePlanResult>((resolve) => results.push(resolve)));
    render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    expect(await flushPendingSaves()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    let landed: boolean | undefined;
    await act(async () => void flushPendingSaves().then((ok) => (landed = ok)));
    expect(save).toHaveBeenCalledTimes(1);
    expect(landed).toBeUndefined();
    await act(async () => results[0]?.({ ok: false, reason: "failed" }));
    expect(landed).toBe(false);
  });

  it("sends a waiting save when the planner closes", async () => {
    const save = vi.fn(async () => ({ ok: true }) as const);
    const { unmount } = render(<SavedPlanner bookId="book-a" initialPlan={emptyJuniorPlan} save={save} />);
    fireEvent.click(screen.getByRole("button", { name: "A robot" }));
    unmount();
    expect(save).toHaveBeenCalledTimes(1);
  });
});
