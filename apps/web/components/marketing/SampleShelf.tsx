/* eslint-disable @next/next/no-img-element -- static SVGs from public/: next/image optimisation isn't used on Workers */
import { PencilIcon } from "./icons";

// The shelf of sample books on the landing page (SS-45, design B): the one
// place cream and marigold appear, as the mark of the child's own work.
// Everything here is synthetic: three drawings made for this page
// (public/marketing/*.svg), made-up titles and "a young author" for a name.
// Never a real child's name, drawing or book.

const coverClass =
  "flex flex-col overflow-hidden rounded-[2px_5px_5px_2px] border border-l-[7px] border-(--marketing-book-edge) border-l-(--marketing-book-spine) bg-(--marketing-book-page) shadow-[0_14px_24px_-14px_rgb(30_39_64/0.5)] md:aspect-square";

function Cover({ src, alt, title, by }: { readonly src: string; readonly alt: string; readonly title: string; readonly by: string }) {
  return (
    <div className={coverClass}>
      <img src={src} alt={alt} width={400} height={400} className="block aspect-square w-full object-cover md:aspect-auto md:min-h-0 md:flex-1" />
      <div className="border-t border-line px-2.5 pt-2 pb-2.5 text-center">
        <b className="block font-story text-[13px] leading-tight font-bold md:text-[15px]">{title}</b>
        <span className="text-xs text-ink-muted">{by}</span>
      </div>
    </div>
  );
}

export function SampleShelf() {
  return (
    <section aria-label="Sample books" className="border-t border-b-[3px] border-t-line border-b-marigold bg-paper">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-7 px-5 pt-14 pb-7 md:px-20">
        <div className="grid grid-cols-2 items-end gap-4 md:grid-cols-[210px_minmax(0,1fr)_210px] md:gap-14">
          <Cover
            src="/marketing/sample-cover-snail.svg"
            alt="Sample cover drawing: a snail with a blue shell under the sun"
            title="The Snail Who Was Early"
            by="by a young author, age 6"
          />
          <div className="relative col-span-2 row-start-1 grid grid-cols-1 rounded border border-(--marketing-book-edge) bg-(--marketing-book-page) shadow-[0_16px_30px_-16px_rgb(30_39_64/0.5)] md:col-span-1 md:row-start-auto md:grid-cols-2">
            <span aria-hidden="true" className="absolute inset-y-0 left-1/2 hidden w-px bg-(--marketing-book-edge) md:block" />
            <div className="aspect-square min-w-0 overflow-hidden">
              <img
                src="/marketing/sample-page-fox.svg"
                alt="Sample drawing: a fox on a hill holding a string tied to the moon"
                width={400}
                height={400}
                className="block h-full w-full object-cover"
              />
            </div>
            <div className="flex min-w-0 flex-col justify-center gap-2 border-t border-(--marketing-book-edge) p-5 font-story text-[17px] leading-normal font-medium md:aspect-square md:gap-2.5 md:border-t-0 md:p-[9%] md:text-[22px]">
              <p>Fen the fox could not sleep. The moon was too bright.</p>
              <p>So she climbed the hill to ask if she could borrow it.</p>
              <span className="text-center font-sans text-xs font-normal text-ink-muted">
                <span className="sr-only">Page </span>7
              </span>
            </div>
          </div>
          <Cover
            src="/marketing/sample-cover-robot.svg"
            alt="Sample cover drawing: a robot holding a striped sock"
            title="My Robot Eats Socks"
            by="by a young author, age 9"
          />
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-marigold-soft px-2.5 py-1 text-[13px] font-strong text-marigold-ink">
            <PencilIcon />
            Words and pictures by the authors
          </span>
          <span className="text-sm leading-snug text-ink-muted">Sample books, drawn for this page. Not real children’s work.</span>
        </div>
      </div>
    </section>
  );
}
