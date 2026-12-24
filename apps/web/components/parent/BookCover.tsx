// A stand-in cover for the bookshelf (SS-216), after the mockup's shelf: a
// coloured book with its title. Not the child's artwork and not AI: the
// colour is picked from the book's ID, so a book keeps its cover.

const covers = [
  "bg-cover-night text-white",
  "bg-cover-sky text-ink",
  "bg-cover-rose text-ink",
  "bg-cover-lagoon text-white",
  "bg-marigold text-ink",
] as const;

export function coverClassFor(bookId: string): (typeof covers)[number] {
  let sum = 0;
  for (const char of bookId) sum = (sum * 31 + (char.codePointAt(0) ?? 0)) % 9973;
  return covers[sum % covers.length] ?? covers[0];
}

export function BookCover({ bookId, title }: { readonly bookId: string; readonly title: string }) {
  return (
    <div className={`relative aspect-square w-full overflow-hidden rounded-l-sm rounded-r-card shadow-md transition-[translate,box-shadow] duration-200 group-hover:-translate-y-1 group-hover:shadow-xl motion-reduce:transition-none motion-reduce:group-hover:translate-y-0 ${coverClassFor(bookId)}`}>
      <svg viewBox="0 0 160 160" aria-hidden="true" className="absolute inset-0 h-full w-full" fill="currentColor">
        <circle cx="122" cy="74" r="15" opacity=".3" />
        <path d="M0 126c36-26 70-14 98-6s42 2 62-10v50H0z" opacity=".16" />
        <path d="M0 144c44-16 96-6 160-10v26H0z" opacity=".2" />
      </svg>
      <span aria-hidden="true" className="absolute inset-y-0 left-0 w-2 bg-ink/25" />
      <span className="absolute top-3.5 right-3 left-5 line-clamp-3 font-display text-xl leading-tight break-words">{title}</span>
    </div>
  );
}
