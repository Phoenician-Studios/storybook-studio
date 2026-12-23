import type { AiLevel } from "@storybook-studio/db/access";
import { aiLevelCopy, alwaysIncluded, comingLater, helpersAt, helpersNotAt } from "@/lib/children/aiHelp";

// Everything one AI level includes and leaves out (SS-220). The tick and the
// dash are never the only sign: each list has its own heading.

const tick = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="mt-0.5 flex-none text-teal">
    <path d="M5 12.5l4.5 4.5L19 7.5" />
  </svg>
);
const dash = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true" className="mt-0.5 flex-none text-ink-muted">
    <path d="M7 12h10" />
  </svg>
);

export function AiLevelDetails({ level, id }: { readonly level: AiLevel; readonly id?: string }) {
  const { intro, goodFor } = aiLevelCopy[level];
  const included = helpersAt(level);
  const left = helpersNotAt(level);
  return (
    <div id={id} className="flex flex-col gap-3 leading-relaxed">
      <p>{intro}</p>
      <div className="flex flex-col gap-2">
        <p className="font-strong">{included.length === 0 ? "What your child can do" : "Helpers included"}</p>
        <ul className="flex flex-col gap-2">
          {included.length === 0
            ? alwaysIncluded.map((line) => (
                <li key={line} className="flex gap-2">
                  {tick}
                  <span>{line}</span>
                </li>
              ))
            : included.map((h) => (
                <li key={h.key} className="flex gap-2">
                  {tick}
                  <span className="min-w-0">
                    <span className="font-strong">{h.name}.</span> <span className="text-ink-muted">{h.what}</span>
                  </span>
                </li>
              ))}
        </ul>
      </div>
      {left.length > 0 ? (
        <div className="flex gap-2">
          {dash}
          <p className="min-w-0">
            <span className="font-strong">Not included:</span> {left.map((h) => h.name).join(", ")}.
          </p>
        </div>
      ) : null}
      {level === "full" ? <p className="text-sm text-ink-muted">{comingLater}</p> : null}
      <p className="text-sm">
        <span className="font-strong">Good for</span> {goodFor}
      </p>
    </div>
  );
}
