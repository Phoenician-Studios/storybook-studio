import type { ReactNode } from "react";
import { HeroArt, type HeroScene } from "./HeroArt";

// The opening of every parent page (SS-220): what the page is for, in a warm
// banner with a drawing. Text on every ground is ink, 4.5:1 or more
// (app/semanticColours.test.ts). The drawing is decoration, shown only when the
// banner itself is wide enough: the settings menu narrows it on a tablet.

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
    <header className={`@container overflow-hidden rounded-card ${grounds[scene]}`}>
      <div className="flex items-center justify-between gap-8 px-6 py-7 @lg:px-9 @lg:py-8">
        <div className="flex min-w-0 max-w-2xl flex-col items-start gap-3">
          <h1 className="text-[34px] leading-[1.1] font-semibold wrap-anywhere @lg:text-[42px]">{title}</h1>
          <div className="flex flex-col items-start gap-4 text-lg leading-relaxed">{children}</div>
        </div>
        <div className="hidden w-56 flex-none @2xl:block">
          <HeroArt scene={scene} />
        </div>
      </div>
    </header>
  );
}
