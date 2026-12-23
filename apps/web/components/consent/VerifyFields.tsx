import type { ConsentMethod } from "@storybook-studio/db/access";

// The form fields for the configured verification method (SS-61). Each
// method's fields are named `vpc_*`; the server hands exactly those to the
// verifier. Only the test stand-in (local and staging, SS-215) exists until the method is chosen
// (SS-54).

const checkbox =
  "mt-1 h-6 w-6 flex-none accent-teal focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-focus";

export function VerifyFields({ method }: { readonly method: ConsentMethod }) {
  if (method === "local_test") {
    return (
      <fieldset className="flex flex-col gap-2 rounded-field border-card border-dashed border-field p-4">
        <legend className="px-1 font-strong">Verify you’re a parent</legend>
        <p className="text-[15px] leading-relaxed text-ink-muted">
          This is a test site, and this check is a stand-in: it proves nothing and is recorded as a test. Use made-up
          children only. Never enter a real child’s name, photo, voice, drawing or details.
        </p>
        <label className="flex min-h-control items-start gap-3 font-strong">
          <input type="checkbox" name="vpc_local_test" value="confirm" required className={checkbox} />
          Mark me as verified for testing
        </label>
      </fieldset>
    );
  }
  // A method without fields here can't be completed: fail closed.
  return null;
}

export { checkbox as checkboxClass };
