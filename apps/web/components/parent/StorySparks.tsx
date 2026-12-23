import { Card } from "@/components/ui/Card";

// Questions a parent can ask at the dinner table (SS-220). Fixed copy written
// by us, not AI, and about made-up characters: never a question that asks a
// child about themselves.

const sparks = [
  "Who lives under the stairs, and what do they eat for breakfast?",
  "What if the moon forgot to come out one night?",
  "Which animal would make the worst pirate?",
] as const;

export function StorySparks() {
  return (
    <Card aria-labelledby="sparks-h" padding="md">
      <h2 id="sparks-h" className="text-[22px] font-semibold">
        Need a story spark?
      </h2>
      <p className="leading-relaxed text-ink-muted">Try one of these at dinner or on the way to bed. Silly answers make the best stories.</p>
      <ul className="flex flex-col gap-2">
        {sparks.map((spark) => (
          <li key={spark} className="rounded-card bg-marigold-soft px-4 py-3 font-display text-lg leading-snug">
            {spark}
          </li>
        ))}
      </ul>
    </Card>
  );
}
