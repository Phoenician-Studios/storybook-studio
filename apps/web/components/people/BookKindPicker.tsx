import type { BookView } from "@storybook-studio/db/access";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { setBookModeAction } from "@/lib/books/contributorActions";
import { PickTile } from "./PickTile";

type Mode = BookView["mode"];

// Our own shapes in the brand's colours, like the banners (HeroArt).
const kinds: readonly { readonly mode: Mode; readonly name: string; readonly body: string; readonly ground: string; readonly art: ReactNode }[] = [
  {
    mode: "kid",
    name: "My child’s book",
    body: "Their idea, their words, their pictures.",
    ground: "fill-marigold-soft",
    art: (
      <>
        <rect x="42" y="14" width="96" height="76" rx="5" className="fill-white" transform="rotate(-4 90 52)" />
        <g fill="none" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round">
          <path d="M66 76V52l18-15 18 14v23z" className="stroke-coral" />
          <path d="M80 75V62h9v12" className="stroke-cover-night" />
          <path d="M52 80c22-5 52-4 78-6" className="stroke-teal" />
          <path d="M117 33v.1M117 21v-3M129 33h3M126 24l2-2M108 24l-2-2" className="stroke-marigold" />
        </g>
        <circle cx="117" cy="33" r="7" className="fill-marigold" />
        <g transform="translate(150 66) rotate(32)">
          <rect x="-7" y="-36" width="14" height="50" rx="2" className="fill-coral" />
          <path d="M-7 14H7L0 30z" className="fill-coral" />
          <rect x="-7" y="-24" width="14" height="24" className="fill-cover-rose" />
        </g>
      </>
    ),
  },
  {
    mode: "parent",
    name: "My book for my child",
    body: "You plan it and write it, just for them.",
    ground: "fill-cover-night",
    art: (
      <>
        <path d="M134 14a20 20 0 1014 34 17 17 0 01-14-34z" className="fill-marigold" />
        <circle cx="40" cy="24" r="2.5" className="fill-white" />
        <circle cx="74" cy="14" r="2" className="fill-white" />
        <circle cx="106" cy="26" r="2.5" className="fill-white" />
        <path d="M30 88V50c22-9 42-7 60 5 18-12 38-14 60-5v38c-22-8-42-6-60 5-18-11-38-13-60-5z" className="fill-teal" />
        <path d="M37 80V45c20-7 37-5 53 6v35c-16-10-33-12-53-6z" className="fill-white" />
        <path d="M143 80V45c-20-7-37-5-53 6v35c16-10 33-12 53-6z" className="fill-paper" />
        <path d="M47 55c11-3 21-2 31 3M47 65c11-3 21-2 31 3" className="stroke-sand" strokeWidth="3" fill="none" strokeLinecap="round" />
        <path d="M117 76c-10-7-14-11-14-17 0-8 10-10 14-3 4-7 14-5 14 3 0 6-4 10-14 17z" className="fill-coral" />
      </>
    ),
  },
  {
    mode: "co",
    name: "A family book, made together",
    body: "Everyone adds their own words and pictures.",
    ground: "fill-cover-sky",
    art: (
      <>
        <g fill="none" strokeWidth="9" strokeLinecap="round">
          <path d="M38 88a52 52 0 01104 0" className="stroke-coral" />
          <path d="M48 88a42 42 0 0184 0" className="stroke-marigold" />
          <path d="M58 88a32 32 0 0164 0" className="stroke-teal" />
        </g>
        {[
          { at: "translate(40 60) rotate(24)", body: "fill-cover-night" },
          { at: "translate(140 60) rotate(-24)", body: "fill-coral" },
        ].map((pencil) => (
          <g key={pencil.at} transform={pencil.at}>
            <rect x="-8" y="-38" width="16" height="50" className={pencil.body} />
            <rect x="-8" y="-46" width="16" height="10" rx="4" className="fill-cover-rose" />
            <path d="M-8 12H8L0 32z" className="fill-paper" />
            <path d="M-3 24h6l-3 8z" className="fill-ink" />
          </g>
        ))}
        <path d="M90 90c-9-6-13-10-13-16 0-7 9-9 13-3 4-6 13-4 13 3 0 6-4 10-13 16z" className="fill-white" />
      </>
    ),
  },
];

/** "What kind of book is it?" as three pictures to pick from (SS-87, SS-231). */
export function BookKindPicker({ bookId, mode }: { readonly bookId: string; readonly mode: Mode }) {
  return (
    <Card aria-labelledby="mode-h" gap={4}>
      <form action={setBookModeAction} className="flex flex-col gap-5">
        <input type="hidden" name="bookId" value={bookId} />
        <h2 id="mode-h" className="text-[28px] leading-tight font-semibold">
          What kind of book is it?
        </h2>
        <div role="radiogroup" aria-labelledby="mode-h" className="grid gap-4 sm:grid-cols-3">
          {kinds.map((kind) => (
            <PickTile key={kind.mode} type="radio" name="mode" value={kind.mode} defaultChecked={mode === kind.mode} className="items-center gap-3 p-3 sm:flex-col sm:items-stretch">
              <svg viewBox="0 0 180 104" aria-hidden="true" focusable="false" className="h-auto w-20 flex-none min-[380px]:w-28 rounded-field sm:w-full">
                <rect width="180" height="104" className={kind.ground} />
                {kind.art}
              </svg>
              <span className="flex flex-col gap-0.5 sm:px-1 sm:pb-1">
                <span className="text-lg leading-snug font-strong">{kind.name}</span>
                <span className="leading-snug">{kind.body}</span>
              </span>
            </PickTile>
          ))}
        </div>
        <Button type="submit" className="self-start">
          Save the kind of book
        </Button>
      </form>
    </Card>
  );
}
