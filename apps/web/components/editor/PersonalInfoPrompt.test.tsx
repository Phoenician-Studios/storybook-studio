// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { plainText } from "@/lib/editor/plainText";
import { PersonalInfoPrompt, personalInfoPromptText, personalInfoPromptTitle } from "./PersonalInfoPrompt";

// The gentle personal-information prompt (SS-106). Synthetic copy only.

type Voice = Pick<SpeechSynthesisVoice, "lang" | "localService" | "name">;

function installSpeech(voices: Voice[]) {
  const speak = vi.fn();
  const fake = { getVoices: () => voices, speak, cancel: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
  Object.defineProperty(window, "speechSynthesis", { value: fake, configurable: true });
  vi.stubGlobal(
    "SpeechSynthesisUtterance",
    class {
      voice: unknown = null;
      lang = "";
      rate = 1;
      constructor(readonly text: string) {}
    },
  );
  return speak;
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "speechSynthesis");
});

describe("PersonalInfoPrompt", () => {
  it("shows a heading, plain words and a decorative icon, and focuses OK", () => {
    render(<PersonalInfoPrompt onDismiss={() => undefined} />);
    const region = screen.getByRole("status", { name: personalInfoPromptTitle });
    expect(region.textContent).toContain(personalInfoPromptText);
    expect(region.querySelector("svg")?.closest("[aria-hidden='true']")).not.toBeNull();
    const ok = screen.getByRole("button", { name: "OK" });
    expect(document.activeElement).toBe(ok);
    // Kid-sized targets (CLAUDE.md: at least 48 px).
    expect(ok.className).toContain("min-h-[52px]");
  });

  it("goes away on OK or Escape", () => {
    const onDismiss = vi.fn();
    render(<PersonalInfoPrompt onDismiss={onDismiss} />);
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    fireEvent.keyDown(screen.getByRole("status"), { key: "Escape" });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("reads itself aloud with an on-device voice only", () => {
    const speak = installSpeech([
      { name: "Cloud", lang: "en-US", localService: false },
      { name: "Device", lang: "en-US", localService: true },
    ]);
    render(<PersonalInfoPrompt onDismiss={() => undefined} />);
    fireEvent.click(screen.getByRole("button", { name: "Hear it" }));
    expect(speak).toHaveBeenCalledTimes(1);
    const utterance = speak.mock.calls[0]?.[0] as { text: string; voice: Voice };
    expect(utterance.voice.name).toBe("Device");
    expect(utterance.text).toContain(personalInfoPromptText);
  });

  it("offers no Hear it button when the device has only cloud voices", () => {
    installSpeech([{ name: "Cloud", lang: "en-US", localService: false }]);
    render(<PersonalInfoPrompt onDismiss={() => undefined} />);
    expect(screen.queryByRole("button", { name: "Hear it" })).toBeNull();
  });
});

describe("plainText", () => {
  it("keeps the typed characters exactly, one line per paragraph", () => {
    const doc = {
      type: "doc",
      content: [
        { type: "paragraph", content: [{ type: "text", text: "Pip  called " }, { type: "text", text: "555-010-0199", marks: [{ type: "bold" }] }] },
        { type: "paragraph", content: [{ type: "text", text: "The end." }, { type: "hardBreak" }, { type: "text", text: "Really." }] },
      ],
    };
    expect(plainText(doc)).toBe("Pip  called 555-010-0199\nThe end.\nReally.");
  });
});
