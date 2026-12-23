import Link from "next/link";

// The child's way home from a book (SS-217): a slim bar above the planner,
// editor, cover, flipbook and reader. It leads to the kid home only, never to
// the parent area. The screens send unsaved work when they close.
export function KidBackBar() {
  return (
    <nav aria-label="My books" className="bg-paper-kid px-3 pt-3 font-body text-ink sm:px-6">
      <Link
        href="/kids/home"
        className="inline-flex min-h-14 items-center gap-2.5 rounded-2xl border-2 border-sand bg-white px-5 text-lg font-bold transition-colors duration-150 hover:bg-teal-soft active:bg-teal-soft focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold motion-reduce:transition-none"
      >
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6" />
        </svg>
        My books
      </Link>
    </nav>
  );
}
