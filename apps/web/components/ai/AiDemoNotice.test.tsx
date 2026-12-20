// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { AiDemoNotice } from "./AiDemoNotice";

// The AI demo-mode notice (SS-199): words and an icon, never colour alone,
// in the skin of the screen it sits on (Notice reads the skin variables).

afterEach(cleanup);

describe("AiDemoNotice", () => {
  it("says it is a demo with synthetic data only, as a named note", () => {
    render(<AiDemoNotice />);
    const note = screen.getByRole("note", { name: "Demo: synthetic data only" });
    expect(note.textContent).toContain("Demo: synthetic data only");
    expect(note.textContent).toContain("never a real child’s");
  });

  it("uses the skin utilities, so it follows the kid or grown-up look", () => {
    render(<AiDemoNotice />);
    const note = screen.getByTestId("ai-demo-notice");
    for (const name of ["rounded-card", "border-card", "text-ink"]) expect(note.classList.contains(name), name).toBe(true);
    expect(note.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });
});
