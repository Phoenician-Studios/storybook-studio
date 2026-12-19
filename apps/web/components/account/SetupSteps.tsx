// The family set-up stepper from the "Parent sign-up and consent" mockup
// board. Step 1 is the parent account (SS-60), step 2 the grown-up PIN
// (SS-65: giving consent needs it, so it comes first), step 3 the notice and
// verifiable parental consent (SS-61); then optional permissions (SS-62) and
// child profiles (SS-63).

const steps = ["Your parent account", "Set your grown-up PIN", "Verify you’re a parent", "Choose optional permissions", "Add your child"];

export function SetupSteps({ current }: { readonly current: number }) {
  return (
    <nav aria-label="Set-up steps" className="w-full max-w-[260px] shrink-0">
      <ol className="flex flex-col gap-1.5">
        {steps.map((label, index) => {
          const step = index + 1;
          const isCurrent = step === current;
          return (
            <li
              key={label}
              aria-current={isCurrent ? "step" : undefined}
              className={`flex items-center gap-3 rounded-card px-3 py-2.5 ${isCurrent ? "bg-teal-soft font-strong" : "text-ink-muted"}`}
            >
              <span
                aria-hidden="true"
                className={`grid h-[30px] w-[30px] flex-none place-items-center rounded-full border-card ${isCurrent ? "border-teal text-teal" : "border-field"}`}
              >
                {step}
              </span>
              <span>{label}</span>
            </li>
          );
        })}
      </ol>
      <p className="mt-4 rounded-card border-card border-line bg-white p-3.5 text-sm leading-relaxed text-ink-muted">
        Nothing about your child is collected until step 5, after your consent is recorded.
      </p>
    </nav>
  );
}
