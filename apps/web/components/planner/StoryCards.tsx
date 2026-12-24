import type { ReactNode } from "react";
import type { BoardAnswers } from "@/lib/planner/explorer-plan";
import { AnswerField } from "./AnswerField";
import { landArt, skyArt, spotlightArt } from "./art/sceneArt";
import { PaintIn } from "./PaintIn";

type Character = BoardAnswers["character"];
type Setting = BoardAnswers["setting"];

const scene = "0 0 320 140";

/** The main character, as a collector's card (SS-228). The badge shows the first letter of the name they typed. */
export function CharacterCard({ character, tip, onChange }: { character: Character; tip: string | null; onChange: (field: keyof Character, value: string) => void }) {
  const initial = firstLetter(character.name);
  return (
    <CollectorCard
      id="character-h"
      title="Your main character"
      frame="bg-marigold"
      tip={tip}
      picture={
        <>
          <PaintIn art={spotlightArt} painted={initial !== null} viewBox={scene} className="absolute inset-0" />
          <span aria-hidden="true" className="absolute inset-0 grid place-items-center">
            {initial ? (
              <span key={initial} className="planner-pop font-story text-[60px] leading-none font-semibold text-ink">
                {initial}
              </span>
            ) : (
              <svg width="44" height="44" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="text-ink-muted">
                <path d="M4 20l4-1 11-11-3-3L5 16z" />
              </svg>
            )}
          </span>
        </>
      }
    >
      <AnswerField big label="Name" value={character.name} onChange={(v) => onChange("name", v)} />
      <AnswerField multiline label="What are they like?" value={character.traits} onChange={(v) => onChange("traits", v)} />
      <AnswerField multiline label="What do they want?" value={character.wants} onChange={(v) => onChange("wants", v)} />
    </CollectorCard>
  );
}

/** Where and when: "where" colours the land in, "when" the sky. */
export function SettingCard({ setting, tip, onChange }: { setting: Setting; tip: string | null; onChange: (field: keyof Setting, value: string) => void }) {
  return (
    <CollectorCard
      id="setting-h"
      title="Setting"
      frame="bg-teal"
      tip={tip}
      picture={
        <>
          <PaintIn art={skyArt} painted={setting.when.trim() !== ""} viewBox={scene} className="absolute inset-0" />
          <PaintIn art={landArt} painted={setting.place.trim() !== ""} viewBox={scene} className="absolute inset-0" />
        </>
      }
    >
      <AnswerField multiline label="Where does it happen?" value={setting.place} onChange={(v) => onChange("place", v)} />
      <AnswerField multiline label="When does it happen?" value={setting.when} onChange={(v) => onChange("when", v)} />
    </CollectorCard>
  );
}

function CollectorCard({ id, title, frame, tip, picture, children }: { id: string; title: string; frame: string; tip: string | null; picture: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className={`flex rounded-[30px] p-2.5 shadow-[0_8px_20px_rgba(30,39,64,.14)] sm:p-3 ${frame}`}>
      {/* The picture takes the room left when the card beside it is taller. */}
      <div className="flex w-full flex-col rounded-[21px] bg-paper p-3 sm:p-4">
        <div className="relative min-h-36 flex-1 overflow-hidden rounded-[14px] border-2 border-ink bg-white sm:min-h-44">{picture}</div>
        <div className="relative -mt-6 self-center rounded-full border-2 border-ink bg-white px-6 py-1.5">
          <h2 id={id} className="font-story text-[24px] leading-tight font-semibold">
            {title}
          </h2>
        </div>
        <div className="flex flex-col gap-3.5 px-1 pt-4 pb-2 sm:px-3">
          {tip ? <p className="text-[17px] text-ink-muted">{tip}</p> : null}
          {children}
        </div>
      </div>
    </section>
  );
}

/** The first letter (or emoji) of what was typed, unchanged. */
function firstLetter(text: string): string | null {
  const [first] = new Intl.Segmenter().segment(text.trim());
  return first?.segment ?? null;
}
