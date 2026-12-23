// Children spell by sound (SS-209): "laff" for "laugh", "kwene" for "queen".
// Such a pair can share few letters, so the letter comparison in
// suggestionCheck.ts misses it. This compares the consonant sounds instead.
// A rough guide to English spelling, not a phonetic dictionary: it only has
// to tell a likely respelling from another word.
//
// Linear: a fixed number of simple replacements over one short word.

/** Everyday words whose spelling hides their sound, so no rule below finds them. Lowercase: the child's spelling, then the word. */
const knownSoundSpellings: ReadonlySet<string> = new Set(["wuns once", "wunce once", "wun one", "ize eyes", "ate eight"]);

/** The word's consonant sounds in order, as letters: "laugh" and "laff" are both "lf". Takes a lowercase word. */
function consonantSounds(word: string): string {
  return word
    .replace(/[^\p{L}]/gu, "")
    .replace(/^kn/, "n")
    .replace(/^wr/, "r")
    .replace(/([ao]u)gh(?!t)/g, "$1f")
    .replace(/gh/g, "")
    .replace(/ph/g, "f")
    .replace(/qu/g, "kw")
    .replace(/ck/g, "k")
    .replace(/c(?=[eiy])/g, "s")
    .replace(/c/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s")
    .replace(/(\p{L})\1/gu, "$1")
    .replace(/(?!^)y/g, "")
    .replace(/[aeiou]/g, "");
}

/**
 * True when two lowercase words sound alike enough to be one word spelled two
 * ways. One shared consonant says too little ("ate" and "tie"), so it takes
 * at least two, all the same and in the same order. Both words must start
 * with a vowel, or neither ("abate" isn't "booty").
 */
export function soundsLikeSameWord(from: string, to: string): boolean {
  if (knownSoundSpellings.has(`${from} ${to}`)) return true;
  if (/^[aeiou]/.test(from) !== /^[aeiou]/.test(to)) return false;
  const sounds = consonantSounds(from);
  return sounds.length >= 2 && sounds === consonantSounds(to);
}
