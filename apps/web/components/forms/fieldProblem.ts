// What to say about a field the browser finds a problem with (SS-224). The
// rules stay where they are, on the fields (`required`, `minLength`, `type`,
// `pattern`) and on the server; this only words them. A field can bring its
// own words in `data-error`, for example "Enter your name.".

export type FormField = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;

export function isFormField(target: EventTarget | null): target is FormField {
  return target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement;
}

function missing(field: FormField): string {
  if (field instanceof HTMLSelectElement) return "Choose one from the list.";
  switch (field.type) {
    case "checkbox":
      return "Tick this box to go on.";
    case "radio":
      return "Pick one to go on.";
    case "email":
      return "Enter your email address.";
    case "password":
      return "Enter your password.";
    default:
      return "Fill this in to go on.";
  }
}

/** The message for a field, or null when it is fine. */
export function fieldProblem(field: FormField): string | null {
  const { validity } = field;
  if (validity.valid) return null;
  const own = field.dataset.error;
  if (validity.valueMissing) return own ?? missing(field);
  if (validity.customError) return field.validationMessage;
  if (validity.typeMismatch && field.type === "email") return "Enter an email address like name@example.com.";
  // A digits field ("Enter all 4 digits.") says the same thing however it is wrong.
  if (validity.tooShort && field.inputMode !== "numeric" && !(field instanceof HTMLSelectElement)) {
    return `Use at least ${field.minLength} characters. You have ${field.value.length} so far.`;
  }
  return own ?? "Please check this.";
}

/**
 * Two fields that must be the same (`data-match` names the first one, on the
 * second): marks the second when both are filled in and differ, so it is
 * caught before the form is sent. The server compares them again.
 */
export function checkMatches(form: HTMLFormElement): void {
  for (const field of form.querySelectorAll<HTMLInputElement>("input[data-match]")) {
    const first = form.elements.namedItem(field.dataset.match ?? "");
    const differs = first instanceof HTMLInputElement && first.value !== "" && field.value !== "" && first.value !== field.value;
    field.setCustomValidity(differs ? (field.dataset.matchError ?? "These two don’t match.") : "");
  }
}
