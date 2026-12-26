// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { registerPendingSave } from "@/lib/editor/pendingSaves";
import { useSaveReporter, useSaveState, type SaveState } from "@/lib/editor/saveState";

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
const { SaveBar } = await import("./SaveBar");

const next = { href: "/books/book-a/pages/2", label: "Save and go to page 2" };
const tap = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: next.label }));
  });
};

beforeEach(() => push.mockReset());
afterEach(cleanup);

describe("SaveBar (SS-244)", () => {
  it("lets the last save land, then goes to the next step", async () => {
    let land: (ok: boolean) => void = () => undefined;
    const unregister = registerPendingSave(() => new Promise<boolean>((resolve) => (land = resolve)));
    render(<SaveBar state="saving" next={next} />);
    await tap();
    expect(push).not.toHaveBeenCalled();
    await act(async () => land(true));
    expect(push).toHaveBeenCalledWith(next.href);
    unregister();
  });

  it("stays and says so when the save fails, and can be tried again", async () => {
    let ok = false;
    const unregister = registerPendingSave(async () => ok);
    render(<SaveBar state="failed" next={next} />);
    await tap();
    expect(screen.getByRole("alert").textContent).toMatch(/didn’t save/);
    expect(push).not.toHaveBeenCalled();
    ok = true;
    await tap();
    expect(push).toHaveBeenCalledTimes(1);
    unregister();
  });

  it("has no button without a next step, or while something needs an answer first", () => {
    const { rerender } = render(<SaveBar state="saved" />);
    expect(screen.getByRole("status").textContent).toBe("Saved");
    expect(screen.queryByRole("button")).toBeNull();
    rerender(<SaveBar state="saved" next={next} note="Add your draft first." />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByText("Add your draft first.")).toBeTruthy();
  });
});

describe("useSaveState", () => {
  const reports: ((state: SaveState) => void)[] = [];
  function Saver({ at }: { at: number }) {
    const report = useSaveReporter();
    reports[at] = report;
    return null;
  }
  function Shown() {
    return <p>{useSaveState()}</p>;
  }

  it("shows a running save first, then a failed one, and forgets a saver that is gone", () => {
    const screenWith = (second: boolean) => (
      <>
        <Shown />
        <Saver at={0} />
        {second ? <Saver at={1} /> : null}
      </>
    );
    const { rerender } = render(screenWith(true));
    expect(screen.getByText("saved")).toBeTruthy();
    act(() => {
      reports[0]?.("saving");
      reports[1]?.("failed");
    });
    expect(screen.getByText("saving")).toBeTruthy();
    act(() => reports[0]?.("saved"));
    expect(screen.getByText("failed")).toBeTruthy();
    rerender(screenWith(false));
    expect(screen.getByText("saved")).toBeTruthy();
    act(() => reports[1]?.("failed"));
    expect(screen.getByText("saved")).toBeTruthy();
  });
});
