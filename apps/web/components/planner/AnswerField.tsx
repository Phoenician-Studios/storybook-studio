import { useId } from "react";
import { MAX_FIELD_TEXT } from "@/lib/planner/explorer-plan";
import { fieldBorder, plannerFocus, typedHelpOff } from "./plannerStyles";

/** One answer. A multiline one starts at two lines, grows with its text where the browser can, and drags taller. */
export function AnswerField({
  label,
  value,
  onChange,
  multiline = false,
  big = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  /** The character's name: written large, like a title. */
  big?: boolean;
}) {
  const id = useId();
  const box = `w-full rounded-[14px] ${fieldBorder} bg-white px-3 ${big ? "font-story text-[26px] font-semibold" : "text-[18px]"} ${plannerFocus}`;
  const shared = { id, value, maxLength: MAX_FIELD_TEXT, ...typedHelpOff };
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-[17px] font-bold">
        {label}
      </label>
      {multiline ? (
        <textarea {...shared} rows={2} onChange={(e) => onChange(e.target.value)} className={`${box} field-sizing-content min-h-20 resize-y py-2`} />
      ) : (
        <input {...shared} onChange={(e) => onChange(e.target.value)} className={`${box} min-h-14`} />
      )}
    </div>
  );
}
