import type { ReactNode } from "react";

// The drawings in the parent pages' banners (SS-220): our own simple shapes in
// the brand's colours, in the style of the stand-in covers. Not a child's
// work, not AI output and not a photo. Decoration only, so hidden from
// assistive technology.

export type HeroScene = "story" | "children" | "privacy" | "pin" | "together" | "share" | "checks";

const star = (x: number, y: number, size: number, className = "fill-marigold") => (
  <path
    key={`${x}-${y}`}
    d="M0-10 2.9-3.1 10-2.6 4.6 2.1 6.2 9.2 0 5.4-6.2 9.2-4.6 2.1-10-2.6-2.9-3.1z"
    transform={`translate(${x} ${y}) scale(${size})`}
    className={className}
  />
);

const openBook = (y = 0) => (
  <g transform={`translate(0 ${y})`}>
    <path d="M22 98c30-12 62-10 88 6 26-16 58-18 88-6v52c-30-10-62-8-88 8-26-16-58-18-88-8z" className="fill-teal" />
    <path d="M30 90c28-10 56-8 80 8v52c-24-14-52-16-80-8z" className="fill-white" />
    <path d="M190 90c-28-10-56-8-80 8v52c24-14 52-16 80-8z" className="fill-paper" />
    <path d="M44 104c18-4 34-2 50 5M44 116c18-4 34-2 50 5M44 128c12-3 22-2 32 1" className="stroke-sand" strokeWidth="3" fill="none" strokeLinecap="round" />
    <path d="M124 134c10-22 20-26 28-12 6-12 16-12 24 6-18-4-36-2-52 6z" className="fill-cover-lagoon" />
    <circle cx="166" cy="104" r="6" className="fill-coral" />
  </g>
);

const face = (x: number, y: number, r: number, fill: string, ears: ReactNode) => (
  <g transform={`translate(${x} ${y})`}>
    <g className={fill}>{ears}</g>
    <circle r={r} className={fill} />
    <circle cx={-r * 0.35} cy={-r * 0.08} r={r * 0.11} className="fill-ink" />
    <circle cx={r * 0.35} cy={-r * 0.08} r={r * 0.11} className="fill-ink" />
    <path d={`M${-r * 0.3} ${r * 0.32}q${r * 0.3} ${r * 0.28} ${r * 0.6} 0`} className="stroke-ink" strokeWidth="2.6" fill="none" strokeLinecap="round" />
  </g>
);

const pencil = (transform: string, body: string) => (
  <g transform={transform}>
    <rect x="-8" y="-46" width="16" height="70" className={body} />
    <path d="M-8 24h16L0 44z" className="fill-paper" />
    <path d="M-3 36h6L0 44z" className="fill-ink" />
    <rect x="-8" y="-56" width="16" height="12" rx="4" className="fill-coral" />
  </g>
);

const scenes: Readonly<Record<HeroScene, ReactNode>> = {
  story: (
    <>
      <circle cx="110" cy="72" r="42" className="fill-marigold" />
      <path d="M110 16V4M66 30l-9-9M154 30l9-9M52 70H38M168 70h14" className="stroke-marigold" strokeWidth="6" strokeLinecap="round" />
      {star(28, 44, 1.1, "fill-coral")}
      {star(196, 46, 0.9, "fill-teal")}
      {openBook()}
    </>
  ),
  children: (
    <>
      {star(24, 34, 1)}
      {star(198, 28, 1.1, "fill-teal")}
      {face(54, 82, 28, "fill-coral", <path d="M-26-12-22-40-4-26zM26-12 22-40 4-26z" />)}
      {face(166, 82, 28, "fill-teal-soft", <path d="M-16-22c-6-14-4-30 4-34s8 16 6 32zM16-22c6-14 4-30-4-34s-8 16-6 32z" />)}
      {face(110, 72, 33, "fill-marigold", <><circle cx="-24" cy="-24" r="12" /><circle cx="24" cy="-24" r="12" /></>)}
      <rect x="22" y="112" width="176" height="18" rx="5" className="fill-cover-night" />
      <rect x="34" y="130" width="154" height="18" rx="5" className="fill-teal" />
    </>
  ),
  privacy: (
    <>
      {star(34, 46, 1)}
      {star(190, 58, 0.9, "fill-coral")}
      <path d="M110 12c22 14 42 18 62 18 0 58-16 96-62 122C64 126 48 88 48 30c20 0 40-4 62-18z" className="fill-teal" />
      <path d="M110 118c-26-18-38-30-38-46 0-22 28-28 38-8 10-20 38-14 38 8 0 16-12 28-38 46z" className="fill-paper" />
    </>
  ),
  pin: (
    <>
      {star(38, 34, 1)}
      {star(192, 44, 0.9, "fill-coral")}
      <path d="M78 74V54a32 32 0 0164 0v20" className="stroke-cover-night" strokeWidth="12" fill="none" />
      <rect x="56" y="70" width="108" height="80" rx="16" className="fill-marigold" />
      {[80, 100, 120, 140].map((x) => (
        <circle key={x} cx={x} cy="110" r="6.5" className="fill-ink" />
      ))}
    </>
  ),
  together: (
    <>
      {star(30, 40, 1)}
      {star(194, 36, 1, "fill-teal")}
      <rect x="44" y="30" width="132" height="112" rx="10" className="fill-white" />
      <path d="M56 126c18-32 34-36 48-14 12-20 32-20 60 14z" className="fill-teal" />
      <circle cx="144" cy="58" r="12" className="fill-marigold" />
      {pencil("translate(66 86) rotate(-28)", "fill-cover-sky")}
      {pencil("translate(158 92) rotate(30)", "fill-marigold")}
    </>
  ),
  share: (
    <>
      {star(30, 36, 1)}
      {star(196, 42, 1, "fill-coral")}
      <rect x="66" y="14" width="88" height="76" rx="6" className="fill-marigold" />
      <circle cx="110" cy="46" r="13" className="fill-paper" />
      <path d="M36 62l74 46 74-46v82a8 8 0 01-8 8H44a8 8 0 01-8-8z" className="fill-paper" />
      <path d="M38 148l54-50M182 148l-54-50" className="stroke-sand" strokeWidth="3" strokeLinecap="round" />
      <path d="M110 134c-13-9-19-15-19-23 0-11 14-14 19-4 5-10 19-7 19 4 0 8-6 14-19 23z" className="fill-coral" />
    </>
  ),
  checks: (
    <>
      {star(28, 44, 1, "fill-coral")}
      {openBook(-8)}
      <circle cx="164" cy="48" r="32" className="fill-teal" />
      <path d="M149 49l11 11 20-22" className="stroke-white" strokeWidth="7" fill="none" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
};

export function HeroArt({ scene }: { readonly scene: HeroScene }) {
  return (
    <svg viewBox="0 0 220 160" className="h-auto w-full" aria-hidden="true" focusable="false">
      {scenes[scene]}
    </svg>
  );
}
