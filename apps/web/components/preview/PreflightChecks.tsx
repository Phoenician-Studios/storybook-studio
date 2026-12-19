import { preflightMessage, preflightPassedMessage, printSpecs, type PreflightResult, type TrimId } from "@storybook-studio/book-layout";

// The print checks for a grown-up (SS-95; Preview board, "Print checks"):
// the checks that passed with a tick, then each issue. Blocking issues must be
// fixed before the book can be approved; warnings can be accepted when
// approving (the approval step is SS-96). Codes and page numbers only.

function Tick() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#2E7D4F" strokeWidth="3" strokeLinecap="round" aria-hidden="true" className="mt-0.5 flex-none">
      <path d="M5 12l5 5 9-10" />
    </svg>
  );
}

function Warning({ color }: { readonly color: string }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="2.4" strokeLinecap="round" aria-hidden="true" className="mt-0.5 flex-none">
      <path d="M12 3l10 18H2z" />
      <path d="M12 10v5M12 18v.5" />
    </svg>
  );
}

export function PreflightChecks({ result, product }: { readonly result: PreflightResult; readonly product: TrimId }) {
  const spec = printSpecs[product];
  const blocking = result.issues.filter((i) => i.severity === "blocking");
  const warnings = result.issues.filter((i) => i.severity === "warning");
  return (
    <section aria-labelledby="preflight-h" className="flex flex-col gap-3 rounded-card border border-line bg-white p-6">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="preflight-h" className="text-[22px] font-semibold">
          Ready to print?
        </h2>
        <span className="text-sm font-strong text-ink-muted">
          {result.passed.length} passed · {result.issues.length} to look at
        </span>
      </div>
      {result.passed.length > 0 ? (
        <ul aria-label="Checks that passed" className="flex flex-col gap-2 leading-snug">
          {result.passed.map((check) => (
            <li key={check} className="flex gap-2">
              <Tick />
              {preflightPassedMessage(check, result.printedPages, spec)}
            </li>
          ))}
        </ul>
      ) : null}
      {blocking.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-card border-card border-error p-3">
          <p className="font-strong">Fix before approving</p>
          <ul aria-label="Must be fixed before approving" className="flex flex-col gap-2 leading-snug">
            {blocking.map((issue, i) => (
              <li key={`b-${i}`} className="flex gap-2">
                <Warning color="#B3261E" />
                {preflightMessage(issue, "parent", spec)}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {warnings.length > 0 ? (
        <div className="flex flex-col gap-2 rounded-card bg-[#FFF1D6] p-3">
          <p className="font-strong">Worth a look</p>
          <ul aria-label="Warnings you can accept when approving" className="flex flex-col gap-2 leading-snug">
            {warnings.map((issue, i) => (
              <li key={`w-${i}`} className="flex gap-2">
                <Warning color="#8A5A00" />
                {preflightMessage(issue, "parent", spec)}
              </li>
            ))}
          </ul>
          <p className="text-sm text-ink-muted">You can print with these if you’re happy with how they look.</p>
        </div>
      ) : null}
    </section>
  );
}
