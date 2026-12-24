import { storyTypeInfo, storyTypes, type StoryType } from "@/lib/planner/explorer-plan";
import { storyTypeArt } from "./art/storyTypeArt";
import { PickedMark } from "./PickedMark";
import { plannerFocus } from "./plannerStyles";

/** The kinds of story as a sheet of stickers: any number can be picked (SS-226), and each one lands on the little book. */
export function StoryTypeStickers({ picked, onToggle }: { picked: readonly StoryType[]; onToggle: (type: StoryType) => void }) {
  return (
    <section aria-labelledby="type-h" className="flex flex-col gap-4 rounded-[28px] bg-white p-5 sm:p-7">
      <h2 id="type-h" className="font-story text-[28px] leading-tight font-semibold">
        What kind of story? <span className="block font-body sm:inline text-[16px] font-normal text-ink-muted">(pick as many as you like, or skip this)</span>
      </h2>
      <div role="group" aria-labelledby="type-h" className="grid grid-cols-3 gap-x-1 gap-y-3 sm:grid-cols-4 sm:gap-x-3 lg:grid-cols-6">
        {storyTypes.map((type) => {
          const on = picked.includes(type);
          return (
            <button
              key={type}
              type="button"
              aria-pressed={on}
              onClick={() => onToggle(type)}
              className={`group flex min-h-12 flex-col items-center gap-2 rounded-[20px] px-1 py-3 ${on ? "bg-teal-soft" : "hover:bg-paper"} ${plannerFocus}`}
            >
              <span className="relative">
                <svg
                  aria-hidden="true"
                  viewBox="-6 -6 112 112"
                  className={`h-20 w-20 drop-shadow-[0_3px_4px_rgba(30,39,64,.28)] motion-safe:transition-[scale,rotate] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(.34,1.7,.5,1)] sm:h-24 sm:w-24 ${
                    on ? "scale-110 -rotate-6" : "group-hover:scale-105 group-hover:rotate-3"
                  }`}
                >
                  <circle cx="50" cy="50" r="54" className="fill-white" />
                  {storyTypeArt[type]}
                </svg>
                <PickedMark on={on} className="absolute -top-1 -right-2" />
              </span>
              <span className="text-center text-[16px] leading-tight font-bold sm:text-[17px]">{storyTypeInfo[type].name}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
