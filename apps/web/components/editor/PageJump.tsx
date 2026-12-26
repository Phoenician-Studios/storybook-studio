"use client";

import { useEffect, useRef, useState } from "react";
import { SaveFirstLink } from "@/components/navigation/SaveFirstLink";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";
const step = `inline-flex min-h-14 items-center gap-2 rounded-2xl border-2 border-sand bg-white px-5 text-lg font-bold text-ink ${focus}`;
const tile = "flex size-14 items-center justify-center rounded-2xl border-2 text-lg font-bold";

/**
 * The editor's way to any page of the book (SS-245): back, next, and every
 * page number. The numbers are one row that scrolls by itself on a phone, and
 * wrap on a wider screen. Every link lets the last save land first. It says
 * which page is open, never which pages are finished.
 */
export function PageJump({ bookId, number, pageCount }: { readonly bookId: string; readonly number: number; readonly pageCount: number }) {
  const hrefOf = (page: number) => `/books/${encodeURIComponent(bookId)}/pages/${page}`;
  const row = useRef<HTMLOListElement>(null);
  const open = useRef<HTMLLIElement>(null);

  // On a phone, start with the open page in the middle of the row. Not scrollIntoView: that could move the whole screen too.
  useEffect(() => {
    const list = row.current;
    const item = open.current;
    if (list && item) list.scrollLeft = item.offsetLeft - (list.clientWidth - item.offsetWidth) / 2;
  }, [number]);

  return (
    <nav aria-label="Pages" className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {number > 1 ? (
          <SaveFirstLink href={hrefOf(number - 1)} className={step}>
            Back a page
          </SaveFirstLink>
        ) : null}
        <span className="text-lg font-bold">
          Page {number} of {pageCount}
        </span>
        {number < pageCount ? (
          <SaveFirstLink href={hrefOf(number + 1)} className={step}>
            Next page
          </SaveFirstLink>
        ) : null}
      </div>
      <ol ref={row} aria-label="Go to a page" className="relative -m-2 flex gap-2 overflow-x-auto p-2 sm:flex-wrap sm:overflow-visible">
        {Array.from({ length: pageCount }, (_, index) => index + 1).map((page) => (
          <li key={page} ref={page === number ? open : undefined} className="flex-none">
            {page === number ? (
              <span aria-current="page" className={`${tile} border-teal bg-teal text-white`}>
                <PageName page={page} />
              </span>
            ) : (
              <PageNumberLink page={page} href={hrefOf(page)} />
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

/** Prefetched once someone points at it, so a 32-page book doesn't ask for 32 loading screens each time a page opens. */
function PageNumberLink({ page, href }: { readonly page: number; readonly href: string }) {
  const [wanted, setWanted] = useState(false);
  const want = () => setWanted(true);
  return (
    <SaveFirstLink
      href={href}
      prefetch={wanted ? null : false}
      onPointerEnter={want}
      onFocus={want}
      className={`${tile} border-sand bg-white text-ink hover:bg-teal-soft active:bg-teal-soft ${focus}`}
    >
      <PageName page={page} />
    </SaveFirstLink>
  );
}

/** The number on the tile, read out as "Page 5". */
function PageName({ page }: { readonly page: number }) {
  return (
    <span>
      <span className="sr-only">Page</span> {page}
    </span>
  );
}
