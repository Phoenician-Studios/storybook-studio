import { fieldProblem, type FormField } from "./fieldProblem";

// Puts a field's message on the page beside it, and takes it away (SS-224).
// The styles are `.field-error` and `[data-field-invalid]` in globals.css.
//
// The message is added next to elements React drew, never in place of them,
// and only after someone has pressed a button, so it can't upset hydration.

let count = 0;
const shown = new WeakMap<Element, HTMLElement>();

/** Every field one message speaks for: all of a set of radio buttons, or just the field. */
function together(field: FormField): readonly FormField[] {
  if (!(field instanceof HTMLInputElement) || field.type !== "radio" || !field.form) return [field];
  return [...field.form.querySelectorAll<HTMLInputElement>("input[type=radio]")].filter((radio) => radio.name === field.name);
}

function place(field: FormField, message: HTMLElement): void {
  const choice = field instanceof HTMLInputElement && (field.type === "radio" || field.type === "checkbox");
  const label = field.closest("label");
  if (!choice) {
    field.after(message);
    // Inside the label it would become part of the field's name. It is the
    // field's description instead, which still reads hidden text.
    if (label) message.setAttribute("aria-hidden", "true");
    return;
  }
  // Above the choices, where the eye starts, for a group; under a lone box.
  const group = field.type === "radio" ? field.closest("fieldset") : null;
  if (group) {
    let options: Element = field;
    while (options.parentElement && options.parentElement !== group) options = options.parentElement;
    options.before(message);
  } else (label ?? field).after(message);
}

const describedBy = (field: Element) => (field.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);

function describe(field: Element, ids: readonly string[]): void {
  if (ids.length > 0) field.setAttribute("aria-describedby", ids.join(" "));
  else field.removeAttribute("aria-describedby");
}

/** Shows what is wrong with a field. Returns the message's element, or null when nothing is. */
export function showProblem(field: FormField): HTMLElement | null {
  const text = fieldProblem(field);
  if (text === null) return null;
  const fields = together(field);
  const existing = shown.get(field);
  if (existing?.isConnected) {
    if (existing.textContent !== text) existing.textContent = text;
    return existing;
  }
  const message = document.createElement("span");
  message.id = `field-error-${++count}`;
  message.className = "field-error";
  message.textContent = text;
  place(fields[0] ?? field, message);
  for (const each of fields) {
    shown.set(each, message);
    describe(each, [...describedBy(each).filter((id) => !id.startsWith("field-error-")), message.id]);
    each.setAttribute("data-field-invalid", "");
    // A radio button has no "invalid" of its own; the message describes it.
    if (each.type !== "radio") each.setAttribute("aria-invalid", "true");
  }
  return message;
}

export function clearProblem(field: FormField): void {
  const message = shown.get(field);
  if (!message) return;
  for (const each of together(field)) {
    shown.delete(each);
    describe(each, describedBy(each).filter((id) => id !== message.id));
    each.removeAttribute("data-field-invalid");
    each.removeAttribute("aria-invalid");
  }
  message.remove();
}

/** After a change: the message goes once the field is right, and keeps up while it isn't. */
export function refreshProblem(field: FormField): void {
  if (!shown.has(field)) return;
  if (field.validity.valid) clearProblem(field);
  else showProblem(field);
}
