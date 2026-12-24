import { aiLevels, type AiLevel } from "@storybook-studio/db/access";
import { aiLevelCopy } from "@/lib/children/aiHelp";
import { aiLevelLabels } from "@/lib/children/labels";
import { AiLevelDetails } from "./AiLevelDetails";

interface Props {
  readonly picked: AiLevel | null;
  /** Starts the ID of each level's description. */
  readonly idPrefix: string;
  readonly required?: boolean;
}

/** Off, Light and Full as cards that say what each one includes (SS-220). The radios are named `aiLevel`. */
export function AiLevelPicker({ picked, idPrefix, required = false }: Props) {
  return (
    <div className="grid gap-3 pt-1">
      {aiLevels.map((level) => (
        <div
          key={level}
          className="relative flex flex-col gap-2 rounded-card border-card border-line bg-white p-4 transition-colors duration-150 hover:border-teal has-[:checked]:border-teal has-[:checked]:bg-teal-soft has-[:focus-visible]:outline-3 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus motion-reduce:transition-none"
        >
          {/* The label's ::after covers the card, so a tap anywhere picks the level; its name stays short for screen readers. */}
          <label className="flex min-h-control items-center gap-3 after:absolute after:inset-0 after:content-['']">
            <input
              type="radio"
              name="aiLevel"
              value={level}
              required={required}
              defaultChecked={level === picked}
              aria-describedby={`${idPrefix}-${level}`}
              className="relative z-10 h-5 w-5 flex-none accent-teal"
            />
            <span className="text-lg">
              <span className="font-strong">{aiLevelLabels[level].name}</span>: {aiLevelCopy[level].tagline}
            </span>
          </label>
          <AiLevelDetails level={level} id={`${idPrefix}-${level}`} />
        </div>
      ))}
    </div>
  );
}
