import { type AnyBoardPlan, isParentPlan, templateOf } from "@/lib/planner/parent-plan";
import { plainCoverArt, templateArt } from "./art/templateArt";
import { storyTypeArt } from "./art/storyTypeArt";
import { PaintIn } from "./PaintIn";

/**
 * The top of the board (SS-228): what the page is for, and a little book that
 * fills with the writer's own answers. Every word on it was typed below, as
 * typed; an answer that isn't there yet is a blank line, never a suggestion.
 */
export function PlanHero({ plan }: { plan: AnyBoardPlan }) {
  const parent = isParentPlan(plan);
  return (
    <header className="relative isolate overflow-hidden rounded-[28px] bg-cover-night text-white">
      <NightSky />
      <div className="flex flex-col items-center gap-6 px-6 pt-8 pb-7 sm:flex-row sm:justify-between sm:px-10 sm:py-8 lg:px-14">
        <div className="flex max-w-lg flex-col gap-3 text-center sm:text-left">
          <h1 className="font-story text-[36px] leading-[1.08] font-semibold text-balance sm:text-[44px] lg:text-[52px]">
            {parent ? "Write a book for your child" : "Plan your story"}
          </h1>
          <p className="text-[18px] leading-snug text-pretty lg:text-[20px]">
            {parent
              ? "Plan it here, in any order. Fill in as much or as little as you like, and your words colour the pictures in."
              : "Start anywhere you like. Your words colour the pictures in!"}
          </p>
        </div>
        <LittleBook plan={plan} />
      </div>
    </header>
  );
}

function LittleBook({ plan }: { plan: AnyBoardPlan }) {
  const { character, setting, storyTypes } = plan.answers;
  const template = templateOf(plan);
  const name = character.name.trim();
  const place = setting.place.trim();
  const started = template !== null || storyTypes.length > 0 || name !== "" || place !== "";
  return (
    // Everything on the book is also in the fields and buttons below.
    <div aria-hidden="true" className="flex shrink-0 flex-col items-center gap-3">
      <div className="relative motion-safe:transition-[rotate] motion-safe:duration-300 sm:rotate-3 sm:hover:rotate-0">
        {/* The pages, under the cover. */}
        <span className="absolute inset-y-1.5 -right-2 left-3 rounded-r-[10px] border border-line bg-[repeating-linear-gradient(90deg,#fff9f0_0_2px,#d8ccb6_2px_3px)]" />
        <div className="relative flex h-[310px] w-[226px] flex-col gap-2.5 rounded-l-[6px] rounded-r-[14px] bg-marigold py-3 pr-3.5 pl-6 text-ink shadow-[0_18px_36px_rgba(0,0,0,.35)]">
          <span className="absolute inset-y-0 left-0 w-3 rounded-l-[6px] bg-ink/25" />
          <div className="flex min-h-[76px] flex-col items-center justify-center gap-1 rounded-[12px] border-2 border-ink bg-paper px-2 py-1.5 text-center">
            {name ? <span className="line-clamp-2 max-w-full font-story text-[23px] leading-[1.1] font-semibold break-words">{name}</span> : <Blank className="my-2 w-28" />}
            {place ? <span className="line-clamp-2 max-w-full text-[14px] leading-tight break-words">{place}</span> : <Blank className="my-1 w-20" />}
          </div>
          <div className="relative min-h-0 flex-1">
            <PaintIn
              key={template ?? "plain"}
              art={template ? templateArt[template] : plainCoverArt}
              painted={started}
              viewBox="0 0 100 130"
              className={`absolute inset-0 rounded-[12px] border-2 border-ink bg-paper ${template ? "planner-pop" : ""}`}
            />
            {storyTypes.length > 0 ? (
              <div className="absolute inset-x-0 -bottom-1.5 flex flex-wrap-reverse justify-center gap-1">
                {storyTypes.map((type) => (
                  <svg key={type} viewBox="-4 -4 108 108" className={`planner-pop drop-shadow-md ${storyTypes.length > 4 ? "h-7 w-7" : "h-11 w-11"}`}>
                    <circle cx="50" cy="50" r="53" className="fill-white" />
                    {storyTypeArt[type]}
                  </svg>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
      <span className="text-[14px]">Just for planning. The real cover comes later.</span>
    </div>
  );
}

function Blank({ className }: { className: string }) {
  return <span className={`block border-b-[3px] border-dotted border-ink/45 ${className}`} />;
}

function NightSky() {
  return (
    <svg aria-hidden="true" viewBox="0 0 1100 360" preserveAspectRatio="xMidYMax slice" className="absolute inset-0 -z-10 h-full w-full">
      <g className="hidden fill-marigold sm:block">
        {[
          [128, 40, 1],
          [452, 40, 0.8],
          [596, 104, 1.2],
          [1052, 66, 0.9],
          [690, 36, 0.7],
        ].map(([x, y, s]) => (
          <path key={x} d="M0-10 2.9-3.1 10-2.6 4.6 2.1 6.2 9.2 0 5.4-6.2 9.2-4.6 2.1-10-2.6-2.9-3.1z" transform={`translate(${x} ${y}) scale(${s})`} />
        ))}
      </g>
      <g className="hidden fill-white sm:block">
        {[
          [180, 28],
          [320, 60],
          [540, 60],
          [650, 160],
          [1010, 150],
          [760, 88],
          [30, 150],
        ].map(([x, y]) => (
          <circle key={x} cx={x} cy={y} r="2.4" />
        ))}
      </g>
      <path d="M0 306c160-60 330-52 500-10s360 30 600-40v104H0z" className="fill-cover-lagoon" />
      <path d="M0 340c220-44 420-20 620-16s330-12 480-40v76H0z" className="fill-teal-dark" />
    </svg>
  );
}
