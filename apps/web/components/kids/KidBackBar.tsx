import { BookNav } from "@/components/navigation/BookNav";
import { NavIcon } from "@/components/navigation/icons";
import { SaveFirstLink } from "@/components/navigation/SaveFirstLink";

// The child's bar above every book screen (SS-217, SS-243): the way home, and
// the parts of the book they are in. It leads to the kid home and the book
// only, never to the parent area. On a phone the icon sits over the word.
export function KidBackBar() {
  return (
    <div className="bg-paper-kid font-body text-ink">
      <div className="mx-auto flex max-w-6xl items-stretch gap-1 px-2 pt-3 sm:gap-4 sm:px-8">
        <nav aria-label="My books" className="flex flex-none">
          <SaveFirstLink
            href="/kids/home"
            className="flex min-h-14 flex-col items-center justify-center rounded-2xl border-2 border-sand bg-white px-1.5 text-[15px] leading-tight font-bold transition-colors duration-150 hover:bg-teal-soft active:bg-teal-soft focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold motion-reduce:transition-none sm:flex-row sm:gap-2.5 sm:px-5 sm:text-lg"
          >
            <NavIcon name="home" size={24} />
            My books
          </SaveFirstLink>
        </nav>
        <BookNav viewer="child" />
      </div>
    </div>
  );
}
