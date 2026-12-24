import { BookCover } from "@/components/parent/BookCover";
import { PersonAvatar, type Maker } from "./PersonAvatar";

interface Props {
  readonly bookId: string;
  readonly name: string;
  /** The family members who work on the book. */
  readonly makers: readonly Maker[];
}

/** The page's banner: the book itself, with the faces of the family making it (SS-231). */
export function MakersHero({ bookId, name, makers }: Props) {
  return (
    <header className="flex flex-col items-center gap-8 overflow-hidden rounded-card bg-marigold-soft px-6 py-8 sm:flex-row sm:justify-between sm:px-9">
      <div className="flex min-w-0 max-w-xl flex-col gap-4 text-lg leading-relaxed">
        <h1 className="text-[34px] leading-[1.1] font-semibold wrap-anywhere sm:text-[42px]">Who’s making “{name}”</h1>
        <p>
          The best books are often made together. One of you writes while the other draws, or you swap halfway. Choose who does what,
          and every page gives credit to the person who really made it.
        </p>
      </div>
      <div aria-hidden="true" className="relative w-44 flex-none pb-7 sm:w-52">
        <div className="rotate-3">
          <BookCover bookId={bookId} title={name} />
        </div>
        <div className="absolute inset-x-0 bottom-0 flex justify-center -space-x-3">
          {makers.slice(0, 4).map((maker) => (
            <span key={maker.key} className="rounded-full bg-white p-1 shadow-md">
              <PersonAvatar maker={maker} size={56} />
            </span>
          ))}
        </div>
      </div>
    </header>
  );
}
