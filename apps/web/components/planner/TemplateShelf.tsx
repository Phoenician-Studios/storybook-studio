import { parentTemplateInfo, parentTemplates, type ParentTemplate } from "@/lib/planner/parent-plan";
import { templateArt } from "./art/templateArt";
import { PickedMark } from "./PickedMark";
import { plannerFocus } from "./plannerStyles";

/** The parent board's templates (SS-69) as books on a shelf. Picking one takes it off the shelf; picking it again puts it back. */
export function TemplateShelf({ picked, onPick }: { picked: ParentTemplate | null; onPick: (template: ParentTemplate | null) => void }) {
  return (
    <section aria-labelledby="template-h" className="flex flex-col gap-4 rounded-[28px] bg-white p-5 sm:p-7">
      <div className="flex flex-col gap-1">
        <h2 id="template-h" className="font-story text-[28px] leading-tight font-semibold">
          Start from a template <span className="block font-body sm:inline text-[16px] font-normal text-ink-muted">(you can skip this)</span>
        </h2>
        <p id="template-about" className="text-[17px] text-ink-muted">
          A template gives you questions to plan with. It doesn’t write anything: every word in the book is yours.
        </p>
      </div>
      <div role="group" aria-labelledby="template-h" aria-describedby="template-about" className="grid grid-cols-3 gap-y-4 sm:grid-cols-5 lg:grid-cols-9">
        {parentTemplates.map((template) => (
          <TemplateBook key={template} template={template} on={picked === template} onClick={() => onPick(picked === template ? null : template)} />
        ))}
        <ShelfPlant />
      </div>
      {picked ? (
        <p key={picked} className="planner-pop self-start rounded-[16px] bg-teal-soft px-4 py-3 text-[18px]">
          {parentTemplateInfo[picked].about}
        </p>
      ) : null}
    </section>
  );
}

const board = "h-3.5 w-full border-t-2 border-[#e3b984] bg-[#c08a4e] shadow-[0_5px_8px_-3px_rgba(30,39,64,.35)]";

function TemplateBook({ template, on, onClick }: { template: ParentTemplate; on: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} className={`group flex min-h-12 flex-col items-center rounded-[12px] ${plannerFocus}`}>
      <span className="relative mt-4 w-[78%] max-w-24">
        <span
          className={`relative block aspect-[10/13] w-full overflow-hidden rounded-l-[4px] rounded-r-[9px] shadow-[3px_0_0_#fff9f0,4px_0_0_#c9bba3] motion-safe:transition-[translate,rotate] motion-safe:duration-300 motion-safe:ease-[cubic-bezier(.34,1.7,.5,1)] ${
            on ? "-translate-y-3 -rotate-3 outline-4 outline-teal" : "group-hover:-translate-y-1.5"
          }`}
        >
          <svg aria-hidden="true" viewBox="0 0 100 130" className="h-full w-full">
            {templateArt[template]}
            <rect width="7" height="130" className="fill-ink" opacity=".22" />
          </svg>
        </span>
        <PickedMark on={on} className="absolute -top-6 -right-3" />
      </span>
      <span aria-hidden="true" className={board} />
      <span className={`mx-1 mt-2.5 rounded-[10px] px-1.5 py-0.5 text-center text-[15px] leading-tight font-bold text-balance ${on ? "bg-teal text-white" : ""}`}>{parentTemplateInfo[template].name}</span>
    </button>
  );
}

/** Fills the tenth place when nine books stand five to a shelf. */
function ShelfPlant() {
  return (
    <span aria-hidden="true" className="hidden flex-col items-center justify-start sm:flex lg:hidden">
      <span className="mt-4 w-[78%] max-w-24">
        <svg viewBox="0 0 100 130" className="block w-full">
          <path d="M50 88C20 82 16 54 22 38c18 6 28 24 28 50zM50 88c30-6 34-34 28-50-18 6-28 24-28 50z" className="fill-teal" />
          <path d="M50 88c-14-20-12-48 0-64 12 16 14 44 0 64z" className="fill-[#7fb069]" />
          <path d="M28 86h44l-6 44H34z" className="fill-coral" />
        </svg>
      </span>
      <span className={board} />
    </span>
  );
}
