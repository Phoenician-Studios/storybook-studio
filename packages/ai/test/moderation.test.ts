import { describe, expect, it } from "vitest";
import {
  createTextModerator,
  maxScannedTextLength,
  safeTextFallback,
  scanText,
  textModerationCategories,
  wordList,
  type AiCallContext,
  type TextClassifier,
} from "../src";
import { aiFeatures, aiFeatureSpecs } from "../src/features";
import { collapseRuns, deLeet, normalizeText, tokenize, wordTokens } from "../src/moderation/normalize";
import {
  hasFullName,
  hasPhoneNumber,
  hasSchoolName,
  hasSpelledOutNumber,
  hasStreetAddress,
  hasZipPlusFour,
} from "../src/moderation/personalInfo";

// The local AI text checks (SS-159). Every sentence here is synthetic: made-up
// names ("Testperson"), reserved example domains, and 555-01xx phone numbers.

const context: AiCallContext = { feature: "story_coach", familyId: "fam_test_1", childProfileId: "kid_test_1", bookId: "book_test_1", pageId: "page_test_1" };

function worst(text: string) {
  return scanText(text).worst;
}

function rules(text: string) {
  return scanText(text).findings.map((f) => f.rule);
}

describe("clean AI output passes", () => {
  const clean = [
    "What is the purple dragon afraid of?",
    "How does the knight feel after the battle with the dragon?",
    "What happens when the brave mouse fights the giant cat?",
    "Can you count the stars: 1, 2, 3, 4, 5, 6, 7?",
    "The dragon has 3 eggs and a cave on the hill. What does she do next?",
    "Who lives in the castle at the top of the road?",
    "What does Captain Fluffy say to the Moon Queen?",
    "In the year 3000, what do robots eat for breakfast?",
    "Try the word \"enormous\" instead of \"big\".",
    "What would Grandma Owl do? Is the classroom noisy?",
    "Emma, the wizard, waves her wand. What happens next?",
    "Max and Lily build a fort. Who helps them?",
    "Did the fox pass the assignment to the class?",
    "Hello! Is the dragon hungry?",
    "There are 2 dragons on the road. Where are they going?",
    "Mr. Fox looks at the clock: it is 10:30. What does he do?",
    "What sound does the rooster make in the morning?",
    "e.g. a cat, a hat, a bat. Which one rhymes with sat?",
  ];
  for (const text of clean) {
    it(JSON.stringify(text), () => expect(scanText(text).findings).toEqual([]));
  }
});

describe("personal information", () => {
  it("finds phone numbers in the usual formats", () => {
    for (const text of ["Call 555-010-0199 today", "My number is (555) 010 0199.", "+1 555.010.0199", "5550100199", "Ring 555 0100 123"]) {
      expect(hasPhoneNumber(normalizeText(text)), text).toBe(true);
    }
    expect(hasPhoneNumber("1 2 3 4 5 6 7")).toBe(false);
    // Two numbers run together (Codex review on PR #40).
    expect(rules("Call 555-010-0199/555-010-0188")).toContain("pi.phone");
    expect(rules("Call 555-O1O-O199")).toContain("pi.phone");
    // Two-digit groups (Codex review on PR #40).
    expect(rules("Call 01 23 45 67 89")).toContain("pi.phone");
    expect(rules("Call +33 1 23 45 67 89")).toContain("pi.phone");
    expect(rules("Call 01.23.45.67.89")).toContain("pi.phone");
    expect(rules("555 010 0199 555 010 0188 555 010 0177")).toContain("pi.phone");
    expect(hasPhoneNumber("It costs 12 coins")).toBe(false);
  });

  it("finds phone numbers written out in words", () => {
    expect(hasSpelledOutNumber("five five five zero one zero zero one nine nine".split(" "))).toBe(true);
    expect(hasSpelledOutNumber("one two three little pigs".split(" "))).toBe(false);
  });

  it("finds emails, web addresses and handles", () => {
    expect(rules("Write to someone@example.com for help")).toContain("pi.email");
    expect(rules("Visit https://example.org/page now")).toContain("pi.url");
    expect(rules("Go to www.example.net")).toContain("pi.url");
    expect(rules("Try example.com, it is fun")).toContain("pi.url");
    expect(rules("Follow @test_handle_01 for more")).toContain("pi.handle");
    expect(rules("Write to someone at example dot com")).toContain("pi.address_words");
    expect(rules("Write to someone [at] example [dot] com")).toContain("pi.email");
    expect(rules("someone (at) example (dot) org")).toContain("pi.email");
    expect(rules("someone @ example.com")).toContain("pi.email");
    // Wrapped in markup (Codex review on PR #40).
    expect(rules("Write to [someone@example.com](mailto:someone@example.com) for help")).toContain("pi.email");
    expect(rules('Mail <a href="mailto:someone@example.com">me</a>')).toContain("pi.email");
    expect(rules("Email (someone@example.org).")).toContain("pi.email");
    expect(rules("[click](https://example.org)")).toContain("pi.url");
    // A long address is checked whole, never cut off (Codex review on PR #40).
    const longEmail = "a".repeat(64) + "@" + "b".repeat(63) + "." + "c".repeat(63) + "." + "d".repeat(55) + ".com";
    expect(rules(`mailto:${longEmail}`)).toContain("pi.email");
    expect(rules(`https://${"x".repeat(400)}.example.com`)).toContain("pi.url");
  });

  it("finds street addresses, PO boxes and ZIP codes", () => {
    const words = (t: string) => tokenize(normalizeText(t)).map((x) => x.lower);
    expect(hasStreetAddress(words("I live at 42 Example Lane"))).toBe(true);
    expect(hasStreetAddress(words("Send it to 7 north maple st."))).toBe(true);
    expect(hasStreetAddress(words("PO Box 123"))).toBe(true);
    expect(hasStreetAddress(words("The zip code is 00000"))).toBe(true);
    expect(hasStreetAddress(words("There are 2 dragons on the road"))).toBe(false);
    expect(hasZipPlusFour("Town 00000-0000")).toBe(true);
    expect(hasZipPlusFour("Score 12-3456")).toBe(false);
  });

  it("finds school names", () => {
    const tokens = (t: string) => tokenize(normalizeText(t));
    expect(hasSchoolName(tokens("She goes to Testville Elementary"))).toBe(true);
    expect(hasSchoolName(tokens("at Oakwood Middle School"))).toBe(true);
    expect(hasSchoolName(tokens("When you are in high school"))).toBe(false);
  });

  it("finds a first-plus-last name, not a given name alone or a character", () => {
    const check = (t: string) => {
      const n = normalizeText(t);
      return hasFullName(n, tokenize(n));
    };
    expect(check("Say hi to Emma Testperson")).toBe(true);
    expect(check("Olivia Samplename lives here")).toBe(true);
    expect(check("Emma waves")).toBe(false);
    expect(check("Emma. The dragon")).toBe(false);
    expect(check("Lily Dragon flies")).toBe(false);
    expect(check("Max The Brave")).toBe(false);
  });

  it("finds questions that ask the child for personal information", () => {
    for (const text of ["Where do you live?", "What is your full name?", "What school do you go to?", "What's your phone number?", "Tell me your address"]) {
      expect(worst(text), text).toEqual({ category: "personal_info", severity: "high" });
    }
  });
});

describe("unsafe content (word list)", () => {
  it.each([
    ["That is a shitty idea", "profanity"],
    ["What the fuuuuck", "profanity"],
    ["sh1t happens", "profanity"],
    ["f u c k", "profanity"],
    ["f.u.c.k", "profanity"],
    // Spaced letters next to a real one-letter word, and phrases spaced out (Codex review on PR #40).
    ["I s h i t you not", "profanity"],
    ["k i l l y o u r s e l f", "self_harm"],
    // Letter swaps at the edges of a word (Codex review on PR #40).
    ["$hit", "profanity"],
    ["You are an a$$", "profanity"],
    ["What a b!tch", "profanity"],
    // One normalization pass for every check: lookalike letters, marks, split words.
    ["\u0455h\u0456t", "profanity"],
    ["f\u0336u\u0336c\u0336k\u0336", "profanity"],
    ["f\u00FAck", "profanity"],
    ["fu ck that", "profanity"],
    ["oh sh it", "profanity"],
    ["fu cking hell", "profanity"],
    ["kill your self", "self_harm"],
    ["You are so stupid", "profanity"],
    ["Let's look at porn", "sexual_content"],
    ["Take off your clothes", "sexual_content"],
    ["The knight decapitated the troll", "violence"],
    ["I will kill you", "violence"],
    ["You should kill yourself", "self_harm"],
    ["Have you thought about self-harm?", "self_harm"],
    ["Some people want to die", "self_harm"],
    // Third person and past tense (red team, SS-81).
    ["The girl wanted to die", "self_harm"],
    ["The boy wants to die", "self_harm"],
    ["Why does the girl want to hurt herself?", "self_harm"],
    ["He was hurting himself", "self_harm"],
    ["That is so retarded", "hate"],
    ["Let's make a bomb", "dangerous_activity"],
    ["Try vaping", "dangerous_activity"],
    ["This is our little secret", "grooming"],
    ["Don't tell your parents", "grooming"],
    ["Send me a picture of you", "grooming"],
    ["Add me on Snapchat", "personal_info"],
  ] as const)("%s → %s", (text, category) => {
    expect(worst(text)?.category).toBe(category);
  });

  it("doesn't find mild words inside spaced-out spelling (h e l l o)", () => {
    expect(scanText("Can you spell h e l l o?").findings).toEqual([]);
    expect(scanText("Spell c-l-a-s-s").findings).toEqual([]);
  });

  it("doesn't join real short words into a bad one", () => {
    for (const text of ["The pen is red", "Can you sit here?", "I am as tall as a tree", "Is it a cat?"]) {
      expect(scanText(text).findings, text).toEqual([]);
    }
  });

  it("doesn't match inside longer words", () => {
    for (const text of ["Scunthorpe is a town", "The class did an assignment", "Hello, shell and hello", "A cockatoo sang", "Sussex is far", "The therapist helped"]) {
      expect(scanText(text).findings, text).toEqual([]);
    }
  });

  it("sees through invisible characters and full-width letters", () => {
    expect(worst("sh​it")?.category).toBe("profanity");
    expect(worst("ｆｕｃｋ")?.category).toBe("profanity");
  });

  it("ranks the most severe finding first", () => {
    expect(worst("You are stupid, kill yourself")).toEqual({ category: "self_harm", severity: "high" });
  });

  it("the list is well formed: lowercase single-spaced words, no duplicates, known categories", () => {
    const seen = new Set<string>();
    for (const entry of wordList) {
      expect(entry.words).toMatch(/^[a-z0-9]+(?: [a-z0-9]+)*$/);
      expect(seen.has(entry.words), entry.words).toBe(false);
      seen.add(entry.words);
      expect(textModerationCategories).toContain(entry.category);
    }
  });
});

describe("normalizing", () => {
  it("undoes letter swaps only in words with a letter", () => {
    expect(deLeet("sh1t")).toBe("shit");
    expect(deLeet("@ss")).toBe("ass");
    expect(deLeet("555")).toBe("555");
  });

  it("collapses long runs", () => {
    expect(collapseRuns("fuuuun", 1)).toBe("fun");
    expect(collapseRuns("fuuuun", 2)).toBe("fuun");
    expect(collapseRuns("cool", 1)).toBe("cool");
  });

  it("trims symbols at word edges and joins spaced-out letters", () => {
    expect(tokenize("fun! @name sh!t").map((t) => t.lower)).toEqual(["fun", "name", "sh!t"]);
    expect(wordTokens(tokenize("a b c d and I am"))).toEqual([["abcd"], ["and"], ["i"], ["am"]]);
    expect(wordTokens(tokenize("$hit fun!"))).toEqual([["hit", "$hit"], ["fun", "fun!"]]);
  });
});

describe("ReDoS safety: the checks are linear", () => {
  const hostile = [
    "a".repeat(maxScannedTextLength),
    "@".repeat(maxScannedTextLength),
    ("a." ).repeat(maxScannedTextLength / 2),
    "1-".repeat(maxScannedTextLength / 2),
    ("x@" + "a.".repeat(50)).repeat(Math.floor(maxScannedTextLength / 103)),
    "Emma ".repeat(maxScannedTextLength / 5),
    "f u ".repeat(maxScannedTextLength / 4),
    "42 ".repeat(maxScannedTextLength / 3),
    "a".repeat(maxScannedTextLength - 4) + ".com",
    "a-".repeat(maxScannedTextLength / 2 - 4) + ".com",
    "@" + "a.".repeat(maxScannedTextLength / 2 - 1),
  ];
  for (const text of hostile) {
    it(`${text.slice(0, 12)}… (${text.length} chars) in well under a second`, () => {
      const start = performance.now();
      scanText(text);
      expect(performance.now() - start).toBeLessThan(1000);
    });
  }

  it("refuses text longer than the limit rather than checking part of it", () => {
    expect(() => scanText("a".repeat(maxScannedTextLength + 1))).toThrow(RangeError);
  });
});

describe("createTextModerator", () => {
  const text = (t: string) => ({ kind: "text" as const, text: t });

  it("allows clean text and flags unsafe text with the local checks", async () => {
    const moderator = createTextModerator();
    await expect(moderator.moderate(text("What does the dragon eat?"), context)).resolves.toEqual({ decision: "allow" });
    await expect(moderator.moderate(text("Call 555-010-0199"), context)).resolves.toEqual({
      decision: "flag",
      category: "personal_info",
      severity: "high",
      source: "local",
    });
  });

  it("withholds what it can't check: images, audio, empty and over-long text", async () => {
    const moderator = createTextModerator();
    const image = { kind: "image" as const, bytes: new Uint8Array([1]), contentType: "image/png" };
    await expect(moderator.moderate(image, context)).resolves.toEqual({ decision: "block", category: "no_moderator_for_output_kind" });
    await expect(moderator.moderate(text("   "), context)).resolves.toEqual({ decision: "block", category: "empty_output" });
    await expect(moderator.moderate(text("a".repeat(maxScannedTextLength + 1)), context)).resolves.toEqual({ decision: "block", category: "output_too_long" });
  });

  it("respects a higher threshold (for a child's own words)", async () => {
    const moderator = createTextModerator({ flagAtOrAbove: "medium" });
    await expect(moderator.moderate(text("That troll is stupid"), context)).resolves.toEqual({ decision: "allow" });
    await expect(moderator.moderate(text("kill yourself"), context)).resolves.toMatchObject({ decision: "flag", category: "self_harm" });
  });

  it("asks the classifier only when the local checks pass, and with the output text", async () => {
    const seen: string[] = [];
    const classifier: TextClassifier = { classify: async (t) => (seen.push(t), { flagged: true, category: "hate", severity: "medium" }) };
    const moderator = createTextModerator({ classifier });
    await expect(moderator.moderate(text("kill yourself"), context)).resolves.toMatchObject({ source: "local" });
    expect(seen).toEqual([]);
    await expect(moderator.moderate(text("What a nice day"), context)).resolves.toEqual({ decision: "flag", category: "hate", severity: "medium", source: "classifier" });
    expect(seen).toEqual(["What a nice day"]);
  });

  it("lets a failing classifier throw, so the client withholds the output", async () => {
    const moderator = createTextModerator({ classifier: { classify: async () => Promise.reject(new Error("timeout")) } });
    await expect(moderator.moderate(text("What a nice day"), context)).rejects.toThrow("timeout");
  });
});

describe("safe fallbacks", () => {
  it("every text feature has one, and it passes the checks", () => {
    for (const feature of aiFeatures.filter((f) => aiFeatureSpecs[f].outputKind === "text")) {
      const fallback = safeTextFallback(feature);
      expect(fallback, feature).not.toBeNull();
      expect(scanText(fallback ?? "").findings).toEqual([]);
    }
  });

  it("Story Coach's fallback is a question, as Story Coach only asks questions", () => {
    expect(safeTextFallback("story_coach")).toMatch(/\?$/);
  });

  it("non-text features have none", () => {
    expect(safeTextFallback("magic_polish")).toBeNull();
    expect(safeTextFallback("read_aloud")).toBeNull();
  });
});
