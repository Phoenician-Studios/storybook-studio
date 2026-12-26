// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentToasts, dismissToast } from "@/lib/toast";
import type { ToggleChange, ToggleOutcome } from "@/lib/consent/toggleOutcomes";
import { ConsentSwitches, type ConsentSwitch } from "./ConsentSwitches";

// The "Privacy and sharing" switches (SS-242): they move when pressed, and
// what stays on screen is what the server saved. The server here is a fake:
// each save waits until the test answers it. Synthetic data only.

const push = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

interface PendingSave {
  readonly change: ToggleChange;
  readonly answer: (outcome: ToggleOutcome) => Promise<void>;
  readonly drop: () => Promise<void>;
}
let saves: PendingSave[] = [];
beforeEach(() => {
  saves = [];
  push.mockReset();
});
afterEach(() => {
  cleanup();
  for (const toast of currentToasts()) dismissToast(toast.id);
});

/** The page around the switches: a saved change comes back as new props, as the re-rendered page does. */
function Page({ narration = false }: { readonly narration?: boolean }) {
  const [on, setOn] = useState<Record<string, boolean>>({ narration });
  const row = (purpose: ConsentSwitch["purpose"], title: string): ConsentSwitch => ({ purpose, title, summary: `About ${title}`, on: on[purpose] ?? false });
  const save = (change: ToggleChange) =>
    new Promise<ToggleOutcome>((resolve, reject) => {
      saves.push({
        change,
        answer: (outcome) =>
          act(async () => {
            if (outcome === "saved") setOn((current) => ({ ...current, [change.purpose]: change.value === "on" }));
            resolve(outcome);
          }),
        drop: () => act(async () => reject(new TypeError("Failed to fetch"))),
      });
    });
  return (
    <ConsentSwitches
      switches={[row("narration", "Narration"), row("gallery", "Gallery")]}
      disabled={false}
      save={save}
      action={async () => undefined}
      returnTo="/settings/privacy"
      savedBefore={false}
    />
  );
}

const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed");
const press = (name: string) => act(async () => void fireEvent.click(screen.getByRole("button", { name })));
/** The "Saving…" line, or the toast once it is saved (SS-241). */
const status = () => `${screen.getByRole("status").textContent}${currentToasts().map((t) => t.message).join("")}`;
const save = (index: number): PendingSave => {
  const found = saves[index];
  if (!found) throw new Error(`no save ${index}`);
  return found;
};

describe("ConsentSwitches (SS-242)", () => {
  it("moves at once, says it is saving, and says saved only when the server has answered", async () => {
    render(<Page />);
    await press("Narration");
    expect(pressed("Narration")).toBe("true");
    expect(status()).toBe("Saving…");
    expect(save(0).change).toEqual({ purpose: "narration", value: "on", returnTo: "/settings/privacy" });
    await save(0).answer("saved");
    expect(pressed("Narration")).toBe("true");
    expect(status()).toBe("Saved.");
  });

  it.each([
    ["pin", "Enter your grown-up PIN first."],
    ["vpc", "Give parental consent first."],
    ["failed", "We couldn’t save that change."],
    ["invalid", "We couldn’t save that change."],
  ] as const)("goes back and says why when the change is refused (%s)", async (outcome, message) => {
    render(<Page narration />);
    await press("Narration");
    expect(pressed("Narration")).toBe("false");
    await save(0).answer(outcome);
    expect(pressed("Narration")).toBe("true");
    expect(status()).toBe("");
    expect(screen.getByText(message, { exact: false })).toBeTruthy();
  });

  it("goes back when no answer comes, without claiming it wasn't saved", async () => {
    render(<Page />);
    await press("Narration");
    await save(0).drop();
    expect(pressed("Narration")).toBe("false");
    expect(status()).toBe("");
    expect(screen.getByText(/couldn’t check whether that was saved/)).toBeTruthy();
  });

  it("quick presses on one switch end in the state last asked for", async () => {
    render(<Page />);
    await press("Narration");
    await press("Narration");
    expect(pressed("Narration")).toBe("false");
    expect(saves.map((s) => s.change.value)).toEqual(["on", "off"]);
    await save(0).answer("saved");
    expect(pressed("Narration")).toBe("false");
    expect(status()).toBe("Saving…");
    await save(1).answer("saved");
    expect(pressed("Narration")).toBe("false");
    expect(status()).toBe("Saved.");
  });

  it("a refused switch goes back while another one stays saved, and Saved isn't claimed for both", async () => {
    render(<Page />);
    await press("Narration");
    await press("Gallery");
    await save(0).answer("failed");
    await save(1).answer("saved");
    expect(pressed("Narration")).toBe("false");
    expect(pressed("Gallery")).toBe("true");
    expect(status()).toBe("");
    expect(screen.getByText(/couldn’t save that change/)).toBeTruthy();
    // Trying again clears the message.
    await press("Narration");
    expect(screen.queryByText(/couldn’t save that change/)).toBeNull();
    await save(2).answer("saved");
    expect(status()).toBe("Saved.");
  });

  it("goes to sign-in when the session has ended", async () => {
    render(<Page />);
    await press("Narration");
    await save(0).answer("signed_out");
    expect(push).toHaveBeenCalledWith("/sign-in");
    expect(pressed("Narration")).toBe("false");
  });
});
