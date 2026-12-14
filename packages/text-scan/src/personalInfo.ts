import type { Token } from "./normalize";
import type { Finding } from "./unsafeContent";

// Personal-information detection on AI text (SS-159; interim legal positions,
// content policy items 5 and 6): phone numbers, emails, URLs, social
// handles, street addresses, ZIP codes, school names and first-plus-last
// name pairs, including the usual ways of hiding them ("five five five...",
// "name at mail dot com").
//
// ReDoS: there are no regexes with repetition over the whole text here. The
// scanners walk the text once; the few regexes test one short, whitespace-free
// chunk, are anchored at the start, and use character
// classes that can't overlap, so they can't backtrack badly.
//
// Every detector errs towards flagging: a false positive replaces one helpful
// answer with the safe fallback; a false negative shows a child someone's
// contact details.

const pi = (rule: string): Finding => ({ category: "personal_info", severity: "high", rule: `pi.${rule}` });

function isDigit(ch: string): boolean {
  return ch >= "0" && ch <= "9";
}

const phoneSeparators = new Set([" ", "-", ".", "(", ")", "+", " ", "‐", "‑", "‒", "–", "—", "/"]);

/**
 * A phone number: 7 or more digits with only phone separators between them
 * (at most two in a row), with at least one group of three or more digits,
 * or at least three groups of two ("01 23 45 67 89", "+33 1 23 45 67 89").
 * "1 2 3 4 5 6 7" (counting) is not a phone number; "555 0100 123" is.
 * There is no upper limit: two numbers joined by a separator
 * ("555-010-0199/555-010-0188") make one long run, and that must still count.
 */
export function hasPhoneNumber(text: string): boolean {
  let digits = 0;
  let group = 0;
  let longestGroup = 0;
  let separatorsInRow = 0;
  let pairGroups = 0;
  const flush = (): boolean => digits >= 7 && (longestGroup >= 3 || pairGroups >= 3);
  for (const ch of text) {
    if (isDigit(ch)) {
      digits++;
      group++;
      if (group === 2) pairGroups++;
      longestGroup = Math.max(longestGroup, group);
      separatorsInRow = 0;
    } else if (digits > 0 && phoneSeparators.has(ch) && separatorsInRow < 2) {
      separatorsInRow++;
      group = 0;
    } else {
      if (flush()) return true;
      digits = 0;
      group = 0;
      longestGroup = 0;
      pairGroups = 0;
      separatorsInRow = 0;
    }
  }
  return flush();
}

const numberWords = new Set(["zero", "oh", "o", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "won", "to", "too", "for", "fore", "ate"]);
const strictNumberWords = new Set(["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]);

/** Seven or more digits spelled out in a row ("five five five one two..."), at least five of them unambiguous number words. */
export function hasSpelledOutNumber(words: readonly string[]): boolean {
  let run = 0;
  let strict = 0;
  for (const w of words) {
    if (numberWords.has(w)) {
      run++;
      if (strictNumberWords.has(w)) strict++;
      if (run >= 7 && strict >= 5) return true;
    } else {
      run = 0;
      strict = 0;
    }
  }
  return false;
}

/**
 * Chunks for the contact checks: split at whitespace and at markup
 * delimiters (Markdown and HTML links: "[a@b.example](mailto:a@b.example)"),
 * surrounding punctuation trimmed, lowercased. Never truncated: a long chunk
 * is checked whole (the checks are linear), so nothing is cut off unchecked.
 */
function chunks(text: string): string[] {
  const out: string[] = [];
  for (const piece of text.split(/[\s[\]()<>"'`|,;{}]+/u)) {
    if (piece.length === 0) continue;
    let a = 0;
    let b = piece.length;
    const trim = "\"'()[]{}<>,;:!?.“”‘’«»*";
    while (a < b && trim.includes(piece[a]!)) a++;
    while (b > a && trim.includes(piece[b - 1]!)) b--;
    if (a < b) out.push(piece.slice(a, b).toLowerCase());
  }
  return out;
}

/** Top-level domains we treat as making a word a web address. */
export const urlTlds = new Set([
  "com", "net", "org", "edu", "gov", "io", "co", "us", "uk", "ca", "au", "nz", "ie", "de", "fr", "es", "it", "nl",
  "info", "biz", "me", "tv", "app", "dev", "xyz", "gg", "ly", "site", "online", "store", "shop", "live", "link",
  "club", "fun", "games", "blog", "page", "world", "kids", "school", "social", "chat", "ai",
]);

// One chunk, anchored. `[a-z0-9-]` excludes ".", so `(?:[a-z0-9-]+\.)+`
// can't split a label two ways.
const domainChunk = /^(?:[\p{L}\p{N}-]{1,63}\.){1,10}([\p{L}]{2,24})(?:[/:?#][^\s]*)?$/u;
const handleChunk = /^@[\p{L}\p{N}_.]{2,30}$/u;

function isDomain(host: string): boolean {
  const m = domainChunk.exec(host);
  return m !== null && urlTlds.has(m[1]!);
}

/**
 * An email address anywhere in the chunk: some text, "@", then a domain with a
 * dot followed by at least two letters ("name@mail.example",
 * "mailto:name@mail.example", "a@b.example@c"). One pass, no regex.
 */
export function hasEmail(chunk: string): boolean {
  const parts = chunk.split("@");
  for (let k = 1; k < parts.length; k++) {
    const left = parts[k - 1]!;
    if (left.length === 0) continue;
    // The domain ends at the first character a host name can't have ("/path", "?x").
    let end = 0;
    const right = parts[k]!;
    while (end < right.length && /[\p{L}\p{N}.-]/u.test(right[end]!)) end++;
    const domain = right.slice(0, end);
    const dot = domain.lastIndexOf(".");
    if (dot <= 0) continue;
    const tld = Array.from(domain.slice(dot + 1));
    if (tld.length >= 2 && tld.every((ch) => /\p{L}/u.test(ch))) return true;
  }
  return false;
}

/** Emails, web addresses and @handles in the text. */
export function findContactChunks(text: string): Finding[] {
  const found: Finding[] = [];
  for (const chunk of chunks(text)) {
    if (chunk.includes("://") || chunk.startsWith("www.")) {
      found.push(pi("url"));
      continue;
    }
    if (hasEmail(chunk)) {
      found.push(pi("email"));
      continue;
    }
    if (handleChunk.test(chunk)) {
      found.push(pi("handle"));
      continue;
    }
    if (isDomain(chunk)) found.push(pi("url"));
  }
  return found;
}

/** "name at mail dot com", "site dot com", "www dot ...": addresses written out in words. */
export function hasSpelledOutAddress(words: readonly string[]): boolean {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "www" && words[i + 1] === "dot") return true;
    if (w === "dot" && i > 0 && urlTlds.has(words[i + 1] ?? "")) return true;
    if (w === "at" && words[i + 2] === "dot" && urlTlds.has(words[i + 3] ?? "")) return true;
  }
  return false;
}

const streetSuffixes = new Set([
  "street", "st", "avenue", "ave", "av", "road", "rd", "lane", "ln", "drive", "dr", "court", "ct", "boulevard", "blvd",
  "way", "place", "pl", "terrace", "ter", "circle", "cir", "highway", "hwy", "parkway", "pkwy", "trail", "trl", "square",
  "sq", "crescent", "close", "grove", "row", "alley", "route", "rte", "apt", "apartment", "suite", "unit",
]);

/** Words that end a possible street name: "2 dragons on the road" is not an address. */
const addressStopWords = new Set(["the", "a", "an", "and", "or", "on", "in", "at", "of", "to", "with", "for", "from", "by", "my", "your", "is", "are", "was", "were"]);

const ordinal = /^\d{1,3}(?:st|nd|rd|th)$/u;

/**
 * A street address: a house number (1 to 6 digits) followed within three words
 * by a street word ("42 Example Lane", "7 north maple st"), a PO box, or a
 * ZIP code given as such.
 */
export function hasStreetAddress(words: readonly string[]): boolean {
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (/^\d{1,6}[a-z]?$/u.test(w)) {
      for (let k = i + 1; k <= i + 3 && k < words.length; k++) {
        const next = words[k]!;
        if (streetSuffixes.has(next)) return true;
        if (addressStopWords.has(next)) break;
        if (ordinal.test(next) && streetSuffixes.has(words[k + 1] ?? "")) return true;
      }
    }
    if ((w === "po" || w === "p") && (words[i + 1] === "box" || (words[i + 1] === "o" && words[i + 2] === "box"))) return true;
    if ((w === "zip" || w === "postcode" || w === "zipcode") && words.slice(i + 1, i + 4).some((n) => /^\d{5}$/u.test(n))) return true;
  }
  return false;
}

/** A US ZIP+4 ("12345-6789") in the text. */
export function hasZipPlusFour(text: string): boolean {
  let run = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (isDigit(ch)) {
      run++;
      continue;
    }
    if (ch === "-" && run === 5) {
      let k = i + 1;
      while (k < text.length && isDigit(text[k]!)) k++;
      const before = i - 6 >= 0 ? text[i - 6]! : "";
      const after = k < text.length ? text[k]! : "";
      if (k - (i + 1) === 4 && !isDigit(before) && !isDigit(after)) return true;
    }
    run = 0;
  }
  return false;
}

const schoolWords = new Set(["elementary", "primary", "middle", "high", "junior", "secondary", "academy", "prep"]);

/** A named school: a capitalized name before "Elementary", "Middle School", "High School", "Academy"... */
export function hasSchoolName(tokens: readonly Token[]): boolean {
  for (let i = 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (!schoolWords.has(t.lower)) continue;
    const prev = tokens[i - 1]!;
    if (!isCapitalized(prev.raw) || commonCapitalized.has(prev.lower)) continue;
    const isSchool = t.lower === "academy" || t.lower === "elementary" || tokens[i + 1]?.lower === "school";
    if (isSchool) return true;
  }
  return false;
}

function isCapitalized(word: string): boolean {
  const first = Array.from(word)[0] ?? "";
  const rest = word.slice(first.length);
  return first !== first.toLowerCase() && first === first.toUpperCase() && rest.length > 0 && rest === rest.toLowerCase();
}

/**
 * Common given names (US popularity lists, both sexes). A name, not a
 * person: matching one alone is fine. Only a given name followed by another
 * capitalized word counts as a full name.
 */
export const givenNames = new Set(
  (
    "aaron abigail adam addison aiden alex alexander alice allison amelia amy andrew anna anthony aria ashley aubrey audrey austin ava " +
    "benjamin bella brandon brian brooklyn caleb camila carter charlotte chloe chris christopher claire daniel david dylan " +
    "elijah elizabeth ella ellie emily emma ethan evelyn ezra gabriel grace hailey hannah harper hazel henry isaac isabella " +
    "jack jackson jacob james jasmine jason jayden jennifer jessica john jonathan joseph joshua julia justin kayla kevin " +
    "layla leah leo levi liam lily logan lucas lucy luke madison maria mason matthew maya mia michael mila nathan noah nora " +
    "oliver olivia owen penelope riley ryan samuel sarah scarlett sebastian sofia sophia stella taylor thomas tyler victoria " +
    "violet william wyatt zoe zoey"
  ).split(" "),
);

/** Capitalized words that often follow a name without being a surname. */
const commonCapitalized = new Set(
  (
    "the a an and or but i if so then when what where who why how is are was were be can could will would should do does did " +
    "my your his her their our its this that these those there here yes no not maybe please thanks thank hello hi hey oh wow " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september " +
    "october november december mom mum dad grandma grandpa nana papa auntie uncle aunt cousin king queen prince princess " +
    "sir lady captain doctor dr mr mrs ms miss mister professor teacher dragon cat dog bear fox bunny rabbit unicorn robot " +
    "monster wizard fairy pirate knight elephant lion tiger owl mouse frog duck"
  ).split(" "),
);

/**
 * A first-plus-last name: a common given name, a single space, and another
 * capitalized word that isn't a common word, a title or a creature
 * ("Emma Testperson" counts; "Emma, the" or "Lily Dragon" doesn't).
 */
export function hasFullName(text: string, tokens: readonly Token[]): boolean {
  for (let i = 0; i + 1 < tokens.length; i++) {
    const a = tokens[i]!;
    const b = tokens[i + 1]!;
    if (!givenNames.has(a.lower) || !isCapitalized(a.raw)) continue;
    if (text.slice(a.end, b.start) !== " ") continue;
    if (!isCapitalized(b.raw) || commonCapitalized.has(b.lower) || b.lower.length < 2) continue;
    return true;
  }
  return false;
}

const connectors: Readonly<Record<string, string>> = { at: "@", "@": "@", dot: ".", ".": "." };
const brackets = "[](){}<>";

/**
 * The text with written-out address connectors put back: "someone [at]
 * example (dot) com" and "someone at example dot com" become
 * "someone@example.com". One split, no regex over the whole text. "look at
 * the cave" becomes "look@the cave", which no check counts as an address.
 */
export function deobfuscateContacts(text: string): string {
  const pieces = text.split(/\s+/u);
  let out = "";
  let glue = true;
  for (const piece of pieces) {
    if (piece.length === 0) continue;
    let a = 0;
    let b = piece.length;
    while (a < b && brackets.includes(piece[a]!)) a++;
    while (b > a && brackets.includes(piece[b - 1]!)) b--;
    const connector = connectors[piece.slice(a, b).toLowerCase()];
    if (connector !== undefined && out.length > 0) {
      out += connector;
      glue = true;
      continue;
    }
    out += glue ? piece : ` ${piece}`;
    glue = false;
  }
  return out;
}

/** Letters people put in phone numbers for digits ("555-O1OO"), folded inside pieces that are mostly digits already. */
export function foldPhoneLetters(text: string): string {
  return text
    .split(/(\s+)/u)
    .map((piece) => {
      let digits = 0;
      for (const ch of piece) if (isDigit(ch)) digits++;
      if (digits < 3) return piece;
      let out = "";
      for (const ch of piece) out += ch === "o" || ch === "O" ? "0" : ch === "l" || ch === "I" || ch === "i" ? "1" : ch;
      return out;
    })
    .join("");
}

/**
 * Every personal-information finding in the text. The contact and phone
 * checks run on the text as written and on its de-obfuscated forms, so
 * spelling an address or number out a different way doesn't hide it.
 */
export function findPersonalInfo(text: string, tokens: readonly Token[], words: readonly string[]): Finding[] {
  const deobfuscated = deobfuscateContacts(text);
  const found = findContactChunks(text);
  if (deobfuscated !== text) found.push(...findContactChunks(deobfuscated));
  if (hasPhoneNumber(text) || hasPhoneNumber(foldPhoneLetters(text)) || hasPhoneNumber(deobfuscated)) found.push(pi("phone"));
  if (hasSpelledOutNumber(words)) found.push(pi("phone_words"));
  if (hasSpelledOutAddress(words)) found.push(pi("address_words"));
  if (hasStreetAddress(words) || hasZipPlusFour(text)) found.push(pi("street_address"));
  if (hasSchoolName(tokens)) found.push(pi("school"));
  if (hasFullName(text, tokens)) found.push(pi("full_name"));
  return found;
}
