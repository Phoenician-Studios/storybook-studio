import type { ReactNode } from "react";
import { HeroArt, type HeroScene } from "./HeroArt";

// The opening of every parent page (SS-220): what the page is for, in a warm
// banner with a drawing. Text on every ground is ink, 4.5:1 or more
// (app/semanticColours.test.ts). The drawing is decoration and hidden on a phone.

const grounds: Readonly<Record<HeroScene, string>> = {
  story: "bg-marigold-soft",
  children: "bg-cover-rose",
  privacy: "bg-teal-soft",
  pin: "bg-teal-soft",
  together: "bg-cover-rose",
  share: "bg-cover-sky",
  checks: "bg-marigold-soft",
};

interface Props {
  readonly scene: HeroScene;
  readonly title: string;
  /** The page's introduction, and any action that belongs to the whole page. */
  readonly children: ReactNode;
}

export function PageHero({ scene, title, children }: Props) {
  return (
    <header className={`flex items-center justify-between gap-8 overflow-hidden rounded-card px-6 py-7 sm:px-9 sm:py-8 ${grounds[scene]}`}>
      <div className="flex min-w-0 max-w-2xl flex-col items-start gap-3">
        <h1 className="text-[34px] leading-[1.1] font-semibold wrap-anywhere sm:text-[42px]">{title}</h1>
        <div className="flex flex-col items-start gap-4 text-lg leading-relaxed">{children}</div>
      </div>
      <div className="w-56 flex-none max-md:hidden">
        <HeroArt scene={scene} />
      </div>
    </header>
  );
}
