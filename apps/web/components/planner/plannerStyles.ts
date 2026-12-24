/** Shared by the pieces of the board planner (SS-228). */
export const plannerFocus = "focus-visible:outline-3 focus-visible:outline-offset-2 focus-visible:outline-teal";

/** Browser spelling and autocorrect off: nothing may change the writer's words. */
export const typedHelpOff = { spellCheck: false, autoCorrect: "off", autoCapitalize: "off", "data-gramm": "false" } as const;

/** A field border that stands out from the page (over 3:1 on white and paper), like a pencil line. */
export const fieldBorder = "border-2 border-ink/55";
