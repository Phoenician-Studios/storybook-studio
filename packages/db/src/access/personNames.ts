// How people are named to each other inside the app (SS-89, SS-122): a child
// by their nickname, a grown-up by the first word of their account name. The
// account name may hold a real surname, so only the first word is ever
// shown, and only inside the app (never in print, emails or public copies:
// those say "A grown-up", see bookCredits.ts).

/** Shown when a grown-up's account name is blank. */
export const grownUpFallbackName = "A grown-up";

/** A grown-up's first name: the first word of their account name. */
export function grownUpFirstName(accountName: string): string {
  return accountName.trim().split(/\s+/)[0] || grownUpFallbackName;
}
