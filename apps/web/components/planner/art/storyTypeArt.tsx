import type { ReactNode } from "react";
import type { StoryType } from "@/lib/planner/explorer-plan";

// The stickers for the kinds of story (SS-228), drawn in a 100 x 100 box. Same
// rules as templateArt.tsx: our own shapes, decoration only. No violet: that
// colour means AI.

const badge = (className: string) => <circle cx="50" cy="50" r="48" className={className} />;
const line = "fill-none stroke-ink";

export const storyTypeArt: Readonly<Record<StoryType, ReactNode>> = {
  adventure: (
    <>
      {badge("fill-cover-sky")}
      <path d="M8 76l28-44 16 24 10-14 30 34a48 48 0 01-84 0z" className="fill-cover-lagoon" />
      <path d="M36 32l9 14-6-2-4 5-5-5-4 3z" className="fill-white" />
      <path d="M62 42V20" data-line="" className={line} strokeWidth="3" strokeLinecap="round" />
      <path d="M62 20l17 6-17 7z" className="fill-coral" />
      <path d="M30 88c4-10 26-8 24-18-1-6-8-6-5-12" data-line="" className="fill-none stroke-marigold" strokeWidth="4" strokeDasharray="6 5" strokeLinecap="round" />
    </>
  ),
  mystery: (
    <>
      {badge("fill-cover-night")}
      <path d="M61 61l20 20" data-line="" className="fill-none stroke-marigold" strokeWidth="10" strokeLinecap="round" />
      <circle cx="44" cy="44" r="25" className="fill-cover-sky stroke-paper" strokeWidth="6" />
      <ellipse cx="44" cy="39" rx="6.5" ry="10" className="fill-ink" />
      <ellipse cx="44" cy="55" rx="4.6" ry="4" className="fill-ink" />
    </>
  ),
  friendship: (
    <>
      {badge("fill-cover-rose")}
      <path d="M50 34c-9-6-12-10-12-15 0-6 9-8 12-1 3-7 12-5 12 1 0 5-3 9-12 15z" className="fill-coral" />
      <path d="M12 79c0-26 6-36 19-36s20 12 20 42a48 48 0 01-39-6z" className="fill-teal" />
      <path d="M88 79c0-26-6-36-19-36S49 55 49 85a48 48 0 0039-6z" className="fill-marigold" />
      {[31, 69].map((x) => (
        <g key={x}>
          <circle cx={x - 5} cy="58" r="2.6" className={x < 50 ? "fill-white" : "fill-ink"} />
          <circle cx={x + 5} cy="58" r="2.6" className={x < 50 ? "fill-white" : "fill-ink"} />
          <path d={`M${x - 5} 65q5 5 10 0`} data-line="" className={`fill-none ${x < 50 ? "stroke-white" : "stroke-ink"}`} strokeWidth="2.6" strokeLinecap="round" />
        </g>
      ))}
    </>
  ),
  how_to: (
    <>
      {badge("fill-marigold-soft")}
      <rect x="24" y="16" width="52" height="66" rx="6" className="fill-white stroke-ink" strokeWidth="3" />
      <rect x="38" y="11" width="24" height="11" rx="4" className="fill-coral" />
      {[34, 50, 66].map((y, i) => (
        <g key={y}>
          <circle cx="36" cy={y} r="6" className={["fill-teal", "fill-marigold", "fill-cover-sky"][i]} />
          <path d={`M48 ${y}h19`} data-line="" className="fill-none stroke-sand" strokeWidth="4" strokeLinecap="round" />
        </g>
      ))}
    </>
  ),
  poems: (
    <>
      {badge("fill-teal-soft")}
      <path d="M78 14C46 18 30 40 28 72c26-4 46-20 50-58z" className="fill-teal" />
      <path d="M22 84c10-26 26-42 46-58" data-line="" className="fill-none stroke-paper" strokeWidth="3" strokeLinecap="round" />
      <path d="M38 84c8-6 12 4 20-1s10 2 16-2" data-line="" className={line} strokeWidth="3.4" strokeLinecap="round" />
    </>
  ),
  fairy_tale: (
    <>
      {badge("fill-[#f9d9b0]")}
      <rect x="22" y="44" width="16" height="42" className="fill-paper" />
      <rect x="62" y="44" width="16" height="42" className="fill-paper" />
      <path d="M36 56h5v5h6v-5h6v5h6v-5h5v38a48 48 0 01-28 0z" className="fill-white" />
      <path d="M18 46l12-24 12 24zM58 46l12-24 12 24z" className="fill-coral" />
      <path d="M42 94V80a8 8 0 0116 0v14a48 48 0 01-16 0z" className="fill-cover-lagoon" />
      <path d="M50 22l2.4 6 6.4.4-5 4 1.8 6.2-5.6-3.4-5.6 3.4 1.8-6.2-5-4 6.4-.4z" className="fill-marigold" />
      <rect x="27" y="54" width="6" height="10" rx="3" className="fill-ink" />
      <rect x="67" y="54" width="6" height="10" rx="3" className="fill-ink" />
    </>
  ),
  funny: (
    <>
      {badge("fill-marigold")}
      <path d="M27 42q7-9 14 0M59 42q7-9 14 0" data-line="" className={line} strokeWidth="4.4" strokeLinecap="round" />
      <path d="M24 54h52c-1 18-12 28-26 28S25 72 24 54z" className="fill-ink" />
      <path d="M35 74c8-8 22-8 30 0-4 5-9 8-15 8s-11-3-15-8z" className="fill-coral" />
      <path d="M29 54h42v6H29z" className="fill-white" />
    </>
  ),
  animal_tale: (
    <>
      {badge("fill-[#cfe8c4]")}
      <path d="M20 18l24 16h12l24-16c4 22 2 40-8 52L50 86 28 70C18 58 16 40 20 18z" className="fill-coral" />
      <path d="M22 54c12-2 22 6 28 20 6-14 16-22 28-20-1 6-3 11-6 16L50 86 28 70c-3-5-5-10-6-16z" className="fill-paper" />
      <circle cx="37" cy="50" r="4" className="fill-ink" />
      <circle cx="63" cy="50" r="4" className="fill-ink" />
      <ellipse cx="50" cy="80" rx="6" ry="5" className="fill-ink" />
    </>
  ),
  big_feelings: (
    <>
      {badge("fill-cover-sky")}
      <path d="M50 84C26 68 14 54 14 38c0-20 27-26 36-7 9-19 36-13 36 7 0 16-12 30-36 46z" className="fill-coral" />
      <circle cx="38" cy="45" r="3.8" className="fill-ink" />
      <circle cx="62" cy="45" r="3.8" className="fill-ink" />
      <path d="M41 60q9-7 18 0" data-line="" className={line} strokeWidth="3.6" strokeLinecap="round" />
      <path d="M66 52c5 7 4 11 0 11s-5-4 0-11z" className="fill-white" />
    </>
  ),
  valuable_lesson: (
    <>
      {badge("fill-cover-lagoon")}
      <path d="M50 18a24 24 0 00-13 44c3 2 3 5 3 8h20c0-3 0-6 3-8a24 24 0 00-13-44z" className="fill-marigold" />
      <path d="M43 68V52l7 5 7-5v16" data-line="" className={line} strokeWidth="3" strokeLinejoin="round" />
      <rect x="40" y="70" width="20" height="6" rx="3" className="fill-paper" />
      <rect x="43" y="78" width="14" height="6" rx="3" className="fill-paper" />
      <path d="M50 12V6M20 24l-4-4M80 24l4-4M15 45H9M85 45h6" data-line="" className="fill-none stroke-marigold" strokeWidth="4" strokeLinecap="round" />
    </>
  ),
  superhero: (
    <>
      {badge("fill-cover-sky")}
      <path d="M50 14l32 10c1 30-8 50-32 62C26 74 17 54 18 24z" className="fill-coral" />
      <path d="M50 23l23 7c0 22-7 36-23 46-16-10-23-24-23-46z" className="fill-paper" />
      <path d="M50 28l5.4 12.6 13.6 1-10.4 8.8 3.3 13.4L50 56.6l-11.9 7.2 3.3-13.4L31 41.6l13.6-1z" className="fill-marigold" />
    </>
  ),
  supervillain: (
    <>
      {badge("fill-coral")}
      <path d="M22 54C14 40 16 24 24 14c2 10 8 16 16 18h20c8-2 14-8 16-18 8 10 10 26 2 40a28 30 0 01-56 0z" className="fill-ink" />
      <path d="M30 44l16 7c-3 8-14 7-16-7zM70 44l-16 7c3 8 14 7 16-7z" className="fill-marigold" />
      <path d="M50 66c-6-6-13 4-22-3 2 12 17 13 22 6 5 7 20 6 22-6-9 7-16-3-22 3z" className="fill-paper" />
    </>
  ),
};
