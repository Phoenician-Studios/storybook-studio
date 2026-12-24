// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Field } from "@/components/account/fields";
import { PinInput } from "@/components/grownUp/PinInput";
import { FormErrors } from "./FormErrors";

// Our own form errors (SS-224). Synthetic data only.

const scrolled = vi.fn();
const onSubmit = vi.fn((event: React.FormEvent) => event.preventDefault());

beforeEach(() => {
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled(this.textContent);
  };
  window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as never;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function show(serverMessage = "") {
  return render(
    <main>
      <FormErrors />
      <form onSubmit={onSubmit}>
        <Field id="email" name="email" type="email" label="Your email" hint="Not a child’s." required />
        <PinInput id="pin" label="PIN" />
        <PinInput id="again" name="pinConfirm" label="Type it again" data-match="pin" data-match-error="The two PINs don’t match." />
        <fieldset>
          <legend>Avatar</legend>
          <p>Pick a face.</p>
          <div>
            <label><input type="radio" name="avatar" value="owl" required data-error="Pick an avatar." />Owl</label>
            <label><input type="radio" name="avatar" value="fox" required data-error="Pick an avatar." />Fox</label>
          </div>
        </fieldset>
        <label><input type="checkbox" name="agree" required />I agree</label>
        <p role="alert">{serverMessage}</p>
        <button type="submit">Send</button>
      </form>
    </main>,
  );
}
const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
const errors = () => [...document.querySelectorAll(".field-error")].map((e) => e.textContent);
const input = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.input(input(id), { target: { value } });

describe("FormErrors", () => {
  it("shows a message beside every field that needs fixing, and goes to the first one", async () => {
    show();
    send();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(errors()).toEqual(["Enter your email address.", "Enter all 4 digits.", "Enter all 4 digits.", "Pick an avatar.", "Tick this box to go on."]);
    await waitFor(() => expect(document.activeElement).toBe(input("email")));
    expect(scrolled).toHaveBeenCalledTimes(1);
    expect(scrolled).toHaveBeenCalledWith("Enter your email address.");
  });

  it("stops the browser's own bubble", () => {
    show();
    expect(fireEvent(input("email"), new Event("invalid", { cancelable: true }))).toBe(false);
  });

  it("describes the field with its message, keeps its hint and its name, and says it is invalid", () => {
    show();
    send();
    send();
    const email = screen.getByRole("textbox");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    const ids = email.getAttribute("aria-describedby")?.split(" ") ?? [];
    expect(ids.map((id) => document.getElementById(id)?.textContent)).toEqual(["Not a child’s.", "Enter your email address."]);
    expect(email.parentElement?.querySelector(".field-error")?.getAttribute("aria-hidden")).toBe("true");
    // One message for the whole set of choices, above them, describing each.
    const owl = screen.getByRole("radio", { name: "Owl" });
    const fox = screen.getByRole("radio", { name: "Fox" });
    expect(owl.getAttribute("aria-describedby")).toBe(fox.getAttribute("aria-describedby"));
    expect(document.getElementById(owl.getAttribute("aria-describedby") ?? "")?.previousElementSibling?.textContent).toBe("Pick a face.");
  });

  it("keeps the message up to date and takes it away once the field is right", () => {
    show();
    send();
    type("email", "pat");
    expect(errors()[0]).toBe("Enter an email address like name@example.com.");
    type("email", "pat@example.test");
    expect(errors()).not.toContain("Enter an email address like name@example.com.");
    expect(input("email").hasAttribute("aria-invalid")).toBe(false);
    expect(input("email").getAttribute("aria-describedby")).toBe("email-hint");
    fireEvent.click(screen.getByRole("radio", { name: "Fox" }));
    fireEvent.click(screen.getByRole("checkbox"));
    expect(errors()).toEqual(["Enter all 4 digits.", "Enter all 4 digits."]);
    expect(screen.getByRole("radio", { name: "Owl" }).hasAttribute("aria-describedby")).toBe(false);
  });

  it("catches two PINs that differ before the form is sent, and lets them through once either is fixed", () => {
    show();
    type("email", "pat@example.test");
    fireEvent.click(screen.getByRole("radio", { name: "Fox" }));
    fireEvent.click(screen.getByRole("checkbox"));
    type("pin", "2468");
    type("again", "1357");
    expect(errors()).toEqual([]);
    send();
    expect(errors()).toEqual(["The two PINs don’t match."]);
    expect(onSubmit).not.toHaveBeenCalled();
    type("pin", "1357");
    expect(errors()).toEqual([]);
    send();
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("goes to an error the server sends back, and to one the page opens with", async () => {
    const view = show("Already here.");
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ top: -500, bottom: -480 } as DOMRect);
    view.unmount();
    show("That PIN isn’t right.");
    expect(scrolled).toHaveBeenLastCalledWith("That PIN isn’t right.");
    fireEvent.submit(document.querySelector("form") as HTMLFormElement);
    (document.querySelector('[role="alert"]') as HTMLElement).textContent = "Too many tries.";
    await waitFor(() => expect(scrolled).toHaveBeenLastCalledWith("Too many tries."));
    vi.restoreAllMocks();
  });
});
