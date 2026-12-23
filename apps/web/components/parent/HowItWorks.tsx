// "From idea to storybook" (SS-220): how a book gets made, for a parent who
// hasn't seen it yet. Fixed copy; each step is something the app does today.

const steps = [
  {
    title: "Dream it up",
    body: "A dragon who’s scared of the dark? A lost sock on the moon? Your child picks a hero, a place and a problem, and the story starts to take shape.",
    ground: "bg-marigold-soft",
    mark: <path d="M12 3a6 6 0 00-3.5 10.9V17h7v-3.1A6 6 0 0012 3zM9.5 20.5h5" />,
  },
  {
    title: "Write it and draw it",
    body: "Page by page, in their own words and pictures. Work on it side by side, or take turns: you write a page, they draw it.",
    ground: "bg-cover-rose",
    mark: <path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM14 6.5l3.5 3.5" />,
  },
  {
    title: "Give it your OK",
    body: "When your child says it’s finished, you read it first. Nothing is shared or printed until you approve it with your grown-up PIN.",
    ground: "bg-teal-soft",
    mark: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  },
  {
    title: "Read it together",
    body: "Snuggle up and turn the pages of a book your child really made, with their name on the cover.",
    ground: "bg-cover-sky",
    mark: <path d="M12 6c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-13c-3-.5-6 0-8 1.5zM12 6v13" />,
  },
] as const;

export function HowItWorks() {
  return (
    <section aria-labelledby="how-h" className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h2 id="how-h" className="text-[28px] leading-tight font-semibold">
          From a wild idea to a real storybook
        </h2>
        <p className="leading-relaxed text-ink-muted">Four steps, at your family’s own pace. Stop whenever you like. The story will be waiting.</p>
      </div>
      <ol className="grid gap-4 sm:grid-cols-2">
        {steps.map((step, i) => (
          <li key={step.title} className={`flex flex-col gap-3 rounded-card p-5 ${step.ground}`}>
            <span aria-hidden="true" className="grid h-12 w-12 place-items-center rounded-full bg-white text-ink">
              <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                {step.mark}
              </svg>
            </span>
            <h3 className="text-lg font-strong">
              {i + 1}. {step.title}
            </h3>
            <p className="leading-relaxed">{step.body}</p>
          </li>
        ))}
      </ol>
    </section>
  );
}
