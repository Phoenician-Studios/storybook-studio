// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { unstable_isUnrecognizedActionError } from "next/navigation";
import { UnrecognizedActionError } from "next/dist/client/components/unrecognized-action-error";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noteActionError, resetOutdatedPage } from "@/lib/outdatedPage";
import { OutdatedPageNotice } from "./OutdatedPageNotice";

afterEach(() => {
  cleanup();
  resetOutdatedPage();
});

const button = () => screen.queryByRole("button", { name: "Reload the page" });

describe("OutdatedPageNotice (SS-227)", () => {
  it("shows once an action is refused by a newer build, and reloads only when asked", () => {
    const reload = vi.fn();
    render(<OutdatedPageNotice reload={reload} />);
    expect(button()).toBeNull();
    // Next's own error class, so a Next upgrade that renames it fails here.
    const error = new UnrecognizedActionError("gone");
    expect(unstable_isUnrecognizedActionError(error)).toBe(true);
    act(() => noteActionError(error));
    expect(screen.getByRole("alert").textContent).toContain("Copy any new words you want to keep");
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(button()!);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("stays quiet for any other failure, such as being offline", () => {
    render(<OutdatedPageNotice />);
    act(() => {
      noteActionError(new TypeError("Failed to fetch"));
      noteActionError(undefined);
    });
    expect(button()).toBeNull();
  });

  it("notices an action's error that nothing caught", () => {
    render(<OutdatedPageNotice />);
    const event = Object.assign(new Event("unhandledrejection"), { reason: new UnrecognizedActionError("gone") });
    act(() => void window.dispatchEvent(event));
    expect(button()).not.toBeNull();
  });
});
