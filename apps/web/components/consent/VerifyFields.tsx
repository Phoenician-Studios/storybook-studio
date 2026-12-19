import type { ConsentMethod } from "@storybook-studio/db/access";

// The form fields for the configured verification method (SS-61). Each
// method's fields are named `vpc_*`; the server hands exactly those to the
// verifier. Only the local test stand-in exists until the method is chosen
// (SS-54).

const checkbox =
  "mt-1 h-6 w-6 flex-none accent-teal focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";

export function VerifyFields({ method }: { readonly method: ConsentMethod }) {
  if (method === "local_test") {
    return (
      <fieldset className="flex flex-col gap-2 rounded-field border-card border-dashed border-field p-4">
        <legend className="px-1 font-strong">Verify you’re a parent</legend>
        <p className="text-[15px] leading-relaxed text-ink-muted">
          Local development only. The real check (for example a card check) replaces this once it is chosen. This proves
          nothing and is recorded as a local test.
        </p>
        <label className="flex min-h-control items-start gap-3 font-strong">
          <input type="checkbox" name="vpc_local_test" value="confirm" required className={checkbox} />
          Mark me as verified for local testing
        </label>
      </fieldset>
    );
  }
  // A method without fields here can't be completed: fail closed.
  return null;
}

export { checkbox as checkboxClass };
