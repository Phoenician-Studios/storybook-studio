// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button, ButtonLink, buttonClass, type ButtonVariant } from "./Button";
import { Card } from "./Card";
import { CollapsibleCard } from "./CollapsibleCard";
import { Notice } from "./Notice";
import { TextLink } from "./TextLink";

// The shared grown-up components (SS-186, docs/skins.md): real buttons and
// links with their names, the skin utilities on every variant (so the route
// group picks the look), and a visible focus outline.

afterEach(cleanup);

const variants: readonly ButtonVariant[] = ["primary", "secondary", "quiet", "danger"];
const focus = ["focus-visible:outline-3", "focus-visible:outline-offset-2", "focus-visible:outline-focus"];

describe("Button", () => {
  it.each(variants)("%s is a real button with its name, the skin's size and a focus outline", (variant) => {
    render(
      <Button type="submit" variant={variant}>
        Save
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Save" });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("type")).toBe("submit");
    for (const name of ["min-h-control", "rounded-control", "font-strong", ...focus]) expect(button.classList.contains(name), name).toBe(true);
  });

  it("gives each variant its own weight: one filled teal, one outlined, one plain, one filled danger", () => {
    const classes = (v: ButtonVariant) => buttonClass(v).split(" ");
    expect(classes("primary")).toEqual(expect.arrayContaining(["bg-teal", "text-white"]));
    expect(classes("secondary")).toEqual(expect.arrayContaining(["border-card", "border-ink", "bg-white", "text-ink"]));
    expect(classes("quiet")).toContain("text-teal");
    expect(classes("quiet").some((c) => c.startsWith("bg-") || c.startsWith("border-"))).toBe(false);
    expect(classes("danger")).toEqual(expect.arrayContaining(["bg-danger", "text-white"]));
    expect(new Set(variants.map((v) => buttonClass(v))).size).toBe(variants.length);
  });

  it("uses no kid-only or hard-coded styling", () => {
    for (const v of variants) expect(buttonClass(v)).not.toMatch(/rounded-2xl|border-2|font-bold|min-h-12|#/);
  });

  it("passes the button's own attributes through", () => {
    const onClick = vi.fn();
    render(
      <Button type="button" variant="danger" disabled aria-label="Delete the draft" className="self-start" onClick={onClick}>
        Delete
      </Button>,
    );
    const button = screen.getByRole("button", { name: "Delete the draft" });
    expect(button).toHaveProperty("disabled", true);
    expect(button.classList.contains("self-start")).toBe(true);
    expect(button.classList.contains("disabled:opacity-60")).toBe(true);
  });

  it("ButtonLink stays a link", () => {
    render(<ButtonLink href="/books/b1/pdf">Download PDF</ButtonLink>);
    const link = screen.getByRole("link", { name: "Download PDF" });
    expect(link.getAttribute("href")).toBe("/books/b1/pdf");
    expect(link.classList.contains("bg-teal")).toBe(true);
  });
});

describe("TextLink", () => {
  it("is a link with its name and a focus outline", () => {
    render(
      <TextLink href="/family" className="self-start">
        Back to your family
      </TextLink>,
    );
    const link = screen.getByRole("link", { name: "Back to your family" });
    expect(link.getAttribute("href")).toBe("/family");
    for (const name of ["text-teal", "font-strong", "self-start", ...focus]) expect(link.classList.contains(name), name).toBe(true);
  });
});

describe("Card", () => {
  it("is a named region with the skin's corners and border, and no coloured outline", () => {
    render(
      <Card aria-labelledby="h" padding="md" gap={2}>
        <h2 id="h">Your family’s books</h2>
      </Card>,
    );
    const card = screen.getByRole("region", { name: "Your family’s books" });
    expect(card.className).toBe("flex flex-col gap-2 rounded-card border-card border-line bg-white p-5");
  });

  it("can be a list item or a plain box", () => {
    render(
      <ul>
        <Card as="li" padding="sm">
          Pip
        </Card>
      </ul>,
    );
    expect(screen.getByRole("listitem").classList.contains("p-4")).toBe(true);
  });
});

describe("Notice", () => {
  it("keeps the live-region role it is given", () => {
    render(
      <Notice role="status" strong>
        Profile added.
      </Notice>,
    );
    const notice = screen.getByRole("status");
    expect(notice.textContent).toBe("Profile added.");
    expect(notice.tagName).toBe("P");
    for (const name of ["rounded-card", "border-card", "border-line", "bg-white", "font-strong", "text-ink"]) expect(notice.classList.contains(name), name).toBe(true);
  });

  it.each([
    ["info", "bg-teal-soft"],
    ["warning", "bg-warning-soft"],
    ["danger", "bg-danger-soft"],
  ] as const)("%s has its own ground and ink text", (tone, ground) => {
    render(
      <Notice as="div" tone={tone} role="status">
        Have a look
      </Notice>,
    );
    const notice = screen.getByRole("status");
    expect(notice.classList.contains(ground)).toBe(true);
    expect(notice.classList.contains("text-ink")).toBe(true);
  });
});

describe("CollapsibleCard", () => {
  it("is a named region that starts closed, opened from its heading with a focus outline", () => {
    render(
      <CollapsibleCard id="extra" title="Extra choices" summary="What is inside.">
        <p>Inside</p>
      </CollapsibleCard>,
    );
    const details = screen.getByRole("region", { name: "Extra choices" }).querySelector("details");
    expect(details?.open).toBe(false);
    const summary = details?.querySelector("summary");
    expect(summary?.textContent).toBe("Extra choicesWhat is inside.");
    expect(summary?.classList.contains("min-h-control")).toBe(true);
    expect(summary?.classList.contains("focus-visible:outline-focus")).toBe(true);
  });

  it("starts open when asked", () => {
    render(
      <CollapsibleCard id="extra" title="Extra choices" summary="What is inside." open>
        <p>Inside</p>
      </CollapsibleCard>,
    );
    expect(screen.getByRole("region", { name: "Extra choices" }).querySelector("details")?.open).toBe(true);
  });
});
