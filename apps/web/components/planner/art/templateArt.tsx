import type { ReactNode } from "react";
import type { ParentTemplate } from "@/lib/planner/parent-plan";

// The little book covers on the template shelf (SS-228), drawn in a 100 x 130
// box. Our own simple shapes in the brand's colours: not a child's work and
// not AI output. Decoration only, so whoever renders one hides it from
// assistive technology. A shape that is only a line has `data-line`, so the
// pencil-sketch version (globals.css) knows not to fill it.

const star = (x: number, y: number, size: number, className = "fill-marigold") => (
  <path
    d="M0-10 2.9-3.1 10-2.6 4.6 2.1 6.2 9.2 0 5.4-6.2 9.2-4.6 2.1-10-2.6-2.9-3.1z"
    transform={`translate(${x} ${y}) scale(${size})`}
    className={className}
  />
);

const cloud = (x: number, y: number, size: number, className = "fill-white") => (
  <path d="M-20 8a8 8 0 010-16 12 12 0 0122-4 10 10 0 0116 8 6 6 0 01-2 12z" transform={`translate(${x} ${y}) scale(${size})`} className={className} />
);

const ground = (className: string) => <rect width="100" height="130" className={className} />;

export const templateArt: Readonly<Record<ParentTemplate, ReactNode>> = {
  bedtime: (
    <>
      {ground("fill-cover-night")}
      <path d="M62 18a27 27 0 100 50 32 32 0 010-50z" className="fill-marigold" />
      {star(74, 30, 0.7)}
      {star(84, 58, 0.45, "fill-white")}
      {star(18, 22, 0.45, "fill-white")}
      {cloud(24, 80, 0.8, "fill-cover-sky")}
      <path d="M0 98c24-16 60-14 100-2v34H0z" className="fill-cover-lagoon" />
      <path d="M58 94l16-14 16 14v20H58z" className="fill-paper" />
      <path d="M54 95l20-18 20 18-4 4-16-14-16 14z" className="fill-coral" />
      <rect x="68" y="96" width="12" height="11" rx="2" className="fill-marigold" />
    </>
  ),
  first_day_of_school: (
    <>
      {ground("fill-cover-sky")}
      <circle cx="18" cy="24" r="10" className="fill-marigold" />
      {cloud(78, 26, 0.7)}
      <path d="M0 104h100v26H0z" className="fill-[#7fb069]" />
      <rect x="12" y="66" width="76" height="42" className="fill-paper" />
      <path d="M32 66l18-20 18 20v42H32z" className="fill-coral" />
      <circle cx="50" cy="66" r="7" className="fill-white" />
      <path d="M50 62v4l3 2" data-line="" className="fill-none stroke-ink" strokeWidth="1.8" strokeLinecap="round" />
      <path d="M43 108V90a7 7 0 0114 0v18z" className="fill-ink" />
      <path d="M50 46V30" data-line="" className="fill-none stroke-ink" strokeWidth="2.4" />
      <path d="M50 30l15 5-15 5z" className="fill-teal" />
      <rect x="17" y="76" width="10" height="12" className="fill-cover-lagoon" />
      <rect x="73" y="76" width="10" height="12" className="fill-cover-lagoon" />
    </>
  ),
  new_sibling: (
    <>
      {ground("fill-cover-rose")}
      <path d="M50 48c-15-10-20-17-20-25 0-11 15-14 20-3 5-11 20-8 20 3 0 8-5 15-20 25z" className="fill-coral" />
      <path d="M0 112h100v18H0z" className="fill-[#e9a9b8]" />
      <path d="M50 80V56a30 30 0 0130 24z" className="fill-marigold" />
      <path d="M20 80h62a31 22 0 01-62 0z" className="fill-teal" />
      <path d="M20 80c-2-8-6-12-13-12" data-line="" className="fill-none stroke-ink" strokeWidth="3.4" strokeLinecap="round" />
      <circle cx="36" cy="110" r="9" className="fill-ink" />
      <circle cx="66" cy="110" r="9" className="fill-ink" />
      <circle cx="36" cy="110" r="4" className="fill-paper" />
      <circle cx="66" cy="110" r="4" className="fill-paper" />
    </>
  ),
  family_history: (
    <>
      {ground("fill-marigold-soft")}
      <path d="M0 110c30-8 70-8 100 0v20H0z" className="fill-[#7fb069]" />
      <path d="M44 114c4-18 3-34 1-50h11c-2 18-2 32 3 50z" className="fill-[#8a5a34]" />
      <path d="M50 12c18-4 30 8 28 20 14 4 16 24 2 32-10 6-20 4-30 2-10 2-22 4-31-3-13-9-9-27 4-31C21 20 34 9 50 12z" className="fill-cover-lagoon" />
      <circle cx="50" cy="28" r="9" className="fill-paper" />
      <circle cx="30" cy="50" r="9" className="fill-marigold" />
      <circle cx="70" cy="50" r="9" className="fill-cover-rose" />
      {[
        [50, 28],
        [30, 50],
        [70, 50],
      ].map(([x = 0, y = 0]) => (
        <path key={x} d={`M${x - 3.5} ${y + 1.5}q3.5 4 7 0`} data-line="" className="fill-none stroke-ink" strokeWidth="1.8" strokeLinecap="round" />
      ))}
    </>
  ),
  memory_book: (
    <>
      {ground("fill-teal")}
      <g transform="rotate(-9 40 50)">
        <rect x="14" y="20" width="52" height="58" rx="2" className="fill-paper" />
        <rect x="19" y="25" width="42" height="38" className="fill-cover-sky" />
        <path d="M19 63V52l12-10 10 9 8-6 12 10v8z" className="fill-cover-lagoon" />
        <circle cx="51" cy="34" r="5" className="fill-marigold" />
      </g>
      <g transform="rotate(8 62 84)">
        <rect x="38" y="58" width="50" height="54" rx="2" className="fill-white" />
        <rect x="43" y="63" width="40" height="35" className="fill-cover-rose" />
        <path d="M63 92c-10-7-13-11-13-16 0-7 9-9 13-2 4-7 13-5 13 2 0 5-3 9-13 16z" className="fill-coral" />
      </g>
      <rect x="28" y="12" width="22" height="9" transform="rotate(-9 40 16)" className="fill-marigold" />
    </>
  ),
  birthday: (
    <>
      {ground("fill-marigold")}
      {star(16, 26, 0.6, "fill-white")}
      {star(86, 40, 0.55, "fill-coral")}
      {star(84, 16, 0.4, "fill-white")}
      <circle cx="14" cy="58" r="3.4" className="fill-teal" />
      <circle cx="32" cy="16" r="3" className="fill-teal" />
      {[34, 50, 66].map((x) => (
        <g key={x}>
          <rect x={x - 2.5} y="44" width="5" height="18" className="fill-white" />
          <path d={`M${x} 28c6 7 5 13 0 13s-6-6 0-13z`} className="fill-coral" />
        </g>
      ))}
      <rect x="24" y="60" width="52" height="24" rx="5" className="fill-cover-rose" />
      <path d="M24 66c0-4 2-6 5-6h42c3 0 5 2 5 6-3 8-9 8-12 1-3 9-10 9-13 0-3 9-10 9-13 0-4 7-11 7-14-1z" className="fill-white" />
      <rect x="14" y="82" width="72" height="28" rx="5" className="fill-teal" />
      <path d="M14 92l12 7 12-7 12 7 12-7 12 7 12-7" data-line="" className="fill-none stroke-marigold" strokeWidth="3" />
      <rect x="8" y="108" width="84" height="7" rx="3.5" className="fill-paper" />
    </>
  ),
  big_first: (
    <>
      {ground("fill-[#cfe8c4]")}
      <path d="M8 74a42 42 0 0184 0h-11a31 31 0 00-62 0z" className="fill-coral" />
      <path d="M19 74a31 31 0 0162 0H70a20 20 0 00-40 0z" className="fill-marigold" />
      <path d="M0 106h100v24H0z" className="fill-[#7fb069]" />
      <circle cx="28" cy="94" r="16" className="fill-white stroke-ink" strokeWidth="4" />
      <circle cx="72" cy="94" r="16" className="fill-white stroke-ink" strokeWidth="4" />
      <path d="M28 94l12-26h24l8 26M40 68l12 26H28M52 94l12-26" data-line="" className="fill-none stroke-teal" strokeWidth="4.4" strokeLinejoin="round" strokeLinecap="round" />
      <path d="M64 68l-2-9h10M34 62h12M40 68v-6" data-line="" className="fill-none stroke-ink" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  family_trip: (
    <>
      {ground("fill-[#f6a77b]")}
      <circle cx="50" cy="50" r="24" className="fill-marigold" />
      <path d="M0 78l26-34 20 26 18-20 36 34v46H0z" className="fill-cover-lagoon" />
      <path d="M0 96h100v34H0z" className="fill-ink" />
      <path d="M4 118h16M32 118h16M60 118h16M88 118h12" data-line="" className="fill-none stroke-marigold" strokeWidth="3" />
      <rect x="34" y="58" width="16" height="12" rx="2" className="fill-marigold" />
      <rect x="52" y="61" width="14" height="9" rx="2" className="fill-cover-rose" />
      <path d="M22 86l8-15h36l12 15z" className="fill-coral" />
      <path d="M31 84l5-10h11v10zM51 74h13l8 10H51z" className="fill-cover-sky" />
      <rect x="14" y="84" width="72" height="18" rx="6" className="fill-coral" />
      <circle cx="31" cy="102" r="8" className="fill-paper stroke-ink" strokeWidth="4" />
      <circle cx="70" cy="102" r="8" className="fill-paper stroke-ink" strokeWidth="4" />
    </>
  ),
  our_pet: (
    <>
      {ground("fill-cover-lagoon")}
      <path d="M22 118c0-24 12-34 28-34s28 10 28 34v12H22z" className="fill-[#c98a4b]" />
      <path d="M26 40c-14-2-20 12-14 34 10 2 16-8 18-20zM74 40c14-2 20 12 14 34-10 2-16-8-18-20z" className="fill-[#8a5a34]" />
      <ellipse cx="50" cy="58" rx="28" ry="27" className="fill-[#e0a868]" />
      <ellipse cx="50" cy="69" rx="14" ry="11" className="fill-paper" />
      <circle cx="39" cy="54" r="3.6" className="fill-ink" />
      <circle cx="61" cy="54" r="3.6" className="fill-ink" />
      <path d="M44 63h12l-6 6z" className="fill-ink" />
      <path d="M50 69v3m-6 1q3 4 6 0 3 4 6 0" data-line="" className="fill-none stroke-ink" strokeWidth="2" strokeLinecap="round" />
      <path d="M31 88h38v7H31z" className="fill-coral" />
      <circle cx="50" cy="98" r="6" className="fill-marigold" />
    </>
  ),
};

/** The cover before a template is picked, and on a child's own plan: open country, no story in it. */
export const plainCoverArt: ReactNode = (
  <>
    {ground("fill-cover-sky")}
    <circle cx="70" cy="40" r="15" className="fill-marigold" />
    {cloud(28, 32, 0.8)}
    <path d="M0 80c22-18 46-14 62-4s28 6 38-2v56H0z" className="fill-[#7fb069]" />
    <path d="M0 98c30-14 66-8 100-14v46H0z" className="fill-teal" />
    <path d="M44 130c2-12 18-14 14-24-2-6-10-6-8-14" data-line="" className="fill-none stroke-paper" strokeWidth="5" strokeLinecap="round" />
  </>
);
