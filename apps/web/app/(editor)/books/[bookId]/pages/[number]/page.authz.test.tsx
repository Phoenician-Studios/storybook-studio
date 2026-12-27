import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for /books/[bookId]/pages/[number] (SS-70): the
// actor is the verified session (the kid-mode child first, else the parent);
// pages are read as the book (`book.read`), the drawing through a signed URL
// (`asset.read`), the plan for the page's note (`book.read`), all tested
// against a local D1 in packages/db. Someone else's book, a missing one and
// a page out of range are "not found". Presence (SS-122): the names for the
// book's room (`listBookPeople`, `book.read`), never in a staff view.
// Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const listPages = vi.fn();
const getStoryPlan = vi.fn();
const getBook = vi.fn();
const getChildProfile = vi.fn();
const loadPagePictureView = vi.fn();
const getPageAbilities = vi.fn();
const listSuggestions = vi.fn();
const getTurn = vi.fn();
const listTurnCandidates = vi.fn();
const listBookPeople = vi.fn();
const loadPageHistory = vi.fn();
const listCharacters = vi.fn();
const listPaperDrawings = vi.fn();
const paperDrawingUploadOpen = vi.fn();
const paperDrawingUploadsOpen = vi.fn();
const getAiLevelForPage = vi.fn();
const getParentWritingHelpSource = vi.fn();
const getPageDraftSource = vi.fn();
const getPageDraftState = vi.fn();
const authorizeDictation = vi.fn();
const getScribeOptions = vi.fn();
const voiceTypingOpen = vi.fn();
const aiDemoModeOn = vi.fn();
const aiHelperOpenFor = vi.fn();
const getMagicPolishStatus = vi.fn();
const imageModerationDemoOn = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  listPages: (...args: unknown[]) => listPages(...args),
  getStoryPlan: (...args: unknown[]) => getStoryPlan(...args),
  getBook: (...args: unknown[]) => getBook(...args),
  getChildProfile: (...args: unknown[]) => getChildProfile(...args),
  getPageAbilities: (...args: unknown[]) => getPageAbilities(...args),
  listSuggestions: (...args: unknown[]) => listSuggestions(...args),
  getTurn: (...args: unknown[]) => getTurn(...args),
  listTurnCandidates: (...args: unknown[]) => listTurnCandidates(...args),
  listBookPeople: (...args: unknown[]) => listBookPeople(...args),
  listCharacters: (...args: unknown[]) => listCharacters(...args),
  listPaperDrawings: (...args: unknown[]) => listPaperDrawings(...args),
  paperDrawingUploadOpen: (...args: unknown[]) => paperDrawingUploadOpen(...args),
  getAiLevelForPage: (...args: unknown[]) => getAiLevelForPage(...args),
  getParentWritingHelpSource: (...args: unknown[]) => getParentWritingHelpSource(...args),
  getPageDraftSource: (...args: unknown[]) => getPageDraftSource(...args),
  getPageDraftState: (...args: unknown[]) => getPageDraftState(...args),
  authorizeDictation: (...args: unknown[]) => authorizeDictation(...args),
  getScribeOptions: (...args: unknown[]) => getScribeOptions(...args),
  getMagicPolishStatus: (...args: unknown[]) => getMagicPolishStatus(...args),
}));
// AI demo mode (SS-199): dev or staging with an unsigned vendor on the demo list (tested in packages/ai and lib/ai).
vi.mock("@/lib/ai/server", async (original) => ({
  ...(await original<typeof import("@/lib/ai/server")>()),
  aiDemoModeOn: () => aiDemoModeOn(),
  aiHelperOpenFor: (...args: unknown[]) => aiHelperOpenFor(...args),
}));
vi.mock("@/lib/moderation/server", async (original) => ({
  ...(await original<typeof import("@/lib/moderation/server")>()),
  imageModerationDemoOn: () => imageModerationDemoOn(),
}));
// Whether voice typing is on for the family (SS-72): the voice-to-text flag and a signed speech vendor.
vi.mock("@/lib/voice/server", () => ({ voiceTypingOpen: (...args: unknown[]) => voiceTypingOpen(...args) }));
// Whether photo upload is on for the family (SS-74): the Images binding and the flag.
vi.mock("@/lib/paperDrawing/server", () => ({ paperDrawingUploadsOpen }));
// The picture state (SS-86): AI versions and signed URLs, each authorized by
// its data-access function (tested in packages/db and lib/aiVersions).
vi.mock("@/lib/aiVersions/view", async (original) => ({
  ...(await original<typeof import("@/lib/aiVersions/view")>()),
  loadPagePictureView: (...args: unknown[]) => loadPagePictureView(...args),
}));
// The editor itself is tested in components/editor; here only what the route hands it.
vi.mock("@/components/editor/TurnPanel", () => ({
  TurnPanel: (props: unknown) => <output data-turn={JSON.stringify(props)} />,
}));
// Version history (SS-76): listPageVersions and a signed URL per earlier drawing, each authorized (packages/db pageVersions.authz).
vi.mock("@/lib/editor/versionView", () => ({ loadPageHistory: (...args: unknown[]) => loadPageHistory(...args) }));
// Presence (SS-122): the room connection and the names are tested in components/editor and lib/bookRoom.
vi.mock("@/components/editor/BookPresence", () => ({
  BookPresence: (props: unknown) => <output data-presence={JSON.stringify(props)} />,
}));
vi.mock("@/components/editor/PageHistory", () => ({
  PageHistory: (props: unknown) => <output data-history={JSON.stringify(props)} />,
}));
vi.mock("@/components/editor/PageSuggestions", () => ({
  PageSuggestions: (props: unknown) => <output data-suggestions={JSON.stringify(props)} />,
}));
vi.mock("@/components/editor/BookPageEditor", () => ({
  BookPageEditor: ({ children, ...props }: { page: unknown; mode: string; children?: ReactNode }) => (
    <>
      <pre data-props={JSON.stringify(props)} />
      {children}
    </>
  ),
}));

class Redirected extends Error {
  constructor(readonly to: string) {
    super(`redirect ${to}`);
  }
}
class NotFound extends Error {}
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  notFound: () => {
    throw new NotFound();
  },
}));

const { AccessDeniedError, InvalidInputError } = await import("@storybook-studio/db/access");
const { default: Page } = await import("./page");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const params = (bookId: string, number: string) => Promise.resolve({ bookId, number });
const pages = Array.from({ length: 12 }, (_, i) => ({
  id: `page-${i}`,
  bookId: "book-a",
  position: i,
  layout: "picture_top",
  text: i === 0 ? "Synthetic words" : "",
  writerContributorId: null,
  illustratorContributorId: null,
  drawingAssetId: i === 0 ? "asset-1" : null,
}));

function presenceOf(html: string) {
  const match = /data-presence="([^"]*)"/.exec(html);
  const encoded = match?.[1];
  return encoded === undefined ? null : JSON.parse(encoded.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
}

function propsOf(html: string) {
  const match = /data-props="([^"]*)"/.exec(html);
  return JSON.parse((match?.[1] ?? "{}").replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, listPages, getStoryPlan, getBook, getChildProfile, loadPagePictureView, getPageAbilities, listSuggestions, getTurn, listTurnCandidates, listBookPeople, loadPageHistory, listCharacters, listPaperDrawings, paperDrawingUploadOpen, getAiLevelForPage, getParentWritingHelpSource, getPageDraftSource, getPageDraftState, authorizeDictation, getScribeOptions, voiceTypingOpen, aiDemoModeOn, imageModerationDemoOn, aiHelperOpenFor, getMagicPolishStatus]) fn.mockReset();
  // Every AI helper is switched off unless a test says so (as today: no signed vendor).
  aiHelperOpenFor.mockResolvedValue(false);
  getMagicPolishStatus.mockResolvedValue(null);
  getPageDraftState.mockResolvedValue({ drafted: false, canUndo: false });
  aiDemoModeOn.mockResolvedValue(false);
  imageModerationDemoOn.mockResolvedValue(false);
  authorizeDictation.mockResolvedValue({ familyId: "fam-a", bookId: "book-a" });
  getScribeOptions.mockResolvedValue({ available: false, children: [], creditedChild: null, lockedToOther: false });
  voiceTypingOpen.mockResolvedValue(false);
  // Not a parent-mode book unless a test says so.
  getParentWritingHelpSource.mockRejectedValue(new InvalidInputError("bookMode"));
  // Whose helpers may be open (SS-240): the book's family.
  getBook.mockResolvedValue({ id: "book-a", familyId: "fam-a" });
  getPageDraftSource.mockRejectedValue(new InvalidInputError("pages"));
  listCharacters.mockResolvedValue([]);
  listPaperDrawings.mockResolvedValue([]);
  paperDrawingUploadOpen.mockResolvedValue(false);
  getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } });
  getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true });
  getTurn.mockResolvedValue(null);
  listTurnCandidates.mockResolvedValue([]);
  listBookPeople.mockResolvedValue([]);
  listSuggestions.mockResolvedValue([]);
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  listPages.mockResolvedValue(pages);
  getStoryPlan.mockResolvedValue({ bookId: "book-a", structure: "junior_spine", answers: { hero: { kind: "typed", text: "Pip" } }, pageCount: 12, updatedAt: new Date(0) });
  loadPagePictureView.mockImplementation(async (_ctx: unknown, _media: unknown, pageId: string) => ({
    pageId,
    originalImageUrl: pageId === "page-0" ? "/media/token-1" : null,
    versions: [],
    shownVersionId: null,
  }));
});

describe("/books/[bookId]/pages/[number]", () => {
  it("shows 'Demo: synthetic data only' (SS-199) on a page that offers an AI helper in AI demo mode, only then", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    const light = { aiLevel: "light", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } };
    getAiLevelForPage.mockResolvedValue(light);
    aiDemoModeOn.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).toContain("Demo: synthetic data only");
    // Not in demo mode (production, local, or an empty demo list): no notice.
    aiDemoModeOn.mockResolvedValue(false);
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).not.toContain("Demo: synthetic data only");
    // No AI feature on the page (AI level Off): no notice, even in demo mode.
    aiDemoModeOn.mockResolvedValue(true);
    getAiLevelForPage.mockResolvedValue({ ...light, aiLevel: "off" });
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).not.toContain("Demo: synthetic data only");
  });

  it("shows the demo notice (SS-199) at AI level Off too, to someone who draws here, while image moderation is a demo vendor (Codex, PR #107)", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    // AI level Off (the default here): no AI helper on the page.
    imageModerationDemoOn.mockResolvedValue(true);
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).toContain("Demo: synthetic data only");
    // Someone who can't draw here saves no pictures: no notice.
    getPageAbilities.mockResolvedValue({ write: true, illustrate: false, suggest: false, decideSuggestions: true, passTurn: true });
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).not.toContain("Demo: synthetic data only");
    // Image moderation not through demo mode: no notice.
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true });
    imageModerationDemoOn.mockResolvedValue(false);
    expect(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).not.toContain("Demo: synthetic data only");
  });

  it("allowed: Story Coach (SS-77) for the child who writes here at AI level Light or Full, its level read as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    for (const aiLevel of ["light", "full"] as const) {
      getAiLevelForPage.mockResolvedValueOnce({ aiLevel, scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
      const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
      expect(props.page.storyCoach).toEqual({ label: { text: "AI helper", kidText: "A computer helped with this." } });
    }
    expect(getAiLevelForPage).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-0" });
  });

  it("denied: no Story Coach at AI level Off, without ai_features consent, for another family, or for someone who can't write here", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    let props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.storyCoach).toBeUndefined();
    for (const reason of ["consent_required", "outside_family"] as const) {
      getAiLevelForPage.mockRejectedValueOnce(new AccessDeniedError(reason));
      props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
      expect(props.page.storyCoach).toBeUndefined();
    }
    getAiLevelForPage.mockClear();
    getPageAbilities.mockResolvedValue({ write: false, illustrate: true });
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.storyCoach).toBeUndefined();
    // The one read is Magic Polish's (SS-84): this person may still change the picture.
    expect(getAiLevelForPage).toHaveBeenCalledTimes(1);
    expect(props.page.magicPolish).toBeUndefined();
  });

  it("allowed: parent writing help (SS-80) for the family's parent on their parent-mode book, read as that parent", async () => {
    currentParent.mockResolvedValue(parentA);
    getParentWritingHelpSource.mockResolvedValue({ scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null }, pageId: "page-0", text: "Synthetic words" });
    for (const aiLevel of ["light", "full"] as const) {
      getAiLevelForPage.mockResolvedValue({ aiLevel, scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } });
      const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
      expect(props.page.writingHelp).toEqual({ label: { text: "AI helper", kidText: "A computer helped with this." } });
    }
    expect(getParentWritingHelpSource).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-0" });
  });

  it("denied: no parent writing help for a kid-mode child, a book not in parent mode, another family, AI level Off, or someone who can't write here", async () => {
    // A kid-mode child: never asked, never shown.
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
    getParentWritingHelpSource.mockResolvedValue({ scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null }, pageId: "page-0", text: "Synthetic words" });
    let props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.writingHelp).toBeUndefined();
    expect(getParentWritingHelpSource).not.toHaveBeenCalled();

    currentChild.mockResolvedValue(null);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } });
    // Not parent mode, or the policy denies (another family, a co-author, no consent).
    getParentWritingHelpSource.mockRejectedValueOnce(new InvalidInputError("bookMode"));
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.writingHelp).toBeUndefined();
    for (const reason of ["outside_family", "co_author_not_allowed", "consent_required"] as const) {
      getParentWritingHelpSource.mockRejectedValueOnce(new AccessDeniedError(reason));
      props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
      expect(props.page.writingHelp).toBeUndefined();
    }
    // AI level Off.
    getAiLevelForPage.mockResolvedValue({ aiLevel: "off", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } });
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.writingHelp).toBeUndefined();
    // Can't write the page.
    getParentWritingHelpSource.mockClear();
    getPageAbilities.mockResolvedValue({ write: false, illustrate: true });
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.writingHelp).toBeUndefined();
    expect(getParentWritingHelpSource).not.toHaveBeenCalled();
  });

  it("a draft of the page (SS-235, SS-240): for the kid-mode child or the parent who writes here, on a planned book, at AI level Full, while the helper is on", async () => {
    const scope = { familyId: "fam-a", bookId: "book-a", childProfileId: null };
    const shown = async () => propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.pageDraft;
    aiHelperOpenFor.mockResolvedValue(true);
    currentParent.mockResolvedValue(parentA);
    getPageDraftSource.mockResolvedValue({ scope, pageId: "page-0", text: "" });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
    expect(await shown()).toEqual({ label: { text: "AI helper", kidText: "A computer helped with this." } });
    expect(getPageDraftSource).toHaveBeenCalledWith({ db, actor: parentA }, { pageId: "page-0" });

    // AI level Light: no drafts.
    getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope });
    expect(await shown()).toBeUndefined();
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
    // The helper is off for the family.
    aiHelperOpenFor.mockImplementation(async (feature: string) => feature !== "page_draft");
    expect(await shown()).toBeUndefined();
    aiHelperOpenFor.mockResolvedValue(true);
    // Pages that didn't come from a story plan, or a denied read.
    for (const error of [new InvalidInputError("pages"), new AccessDeniedError("outside_family")]) {
      getPageDraftSource.mockRejectedValueOnce(error);
      expect(await shown()).toBeUndefined();
    }
    // The kid-mode child, read as that child.
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    expect(await shown()).toEqual({ label: { text: "AI helper", kidText: "A computer helped with this." } });
    expect(getPageDraftSource).toHaveBeenLastCalledWith({ db, actor: childA }, { pageId: "page-0" });
    // Someone who can't write here: never even read.
    getPageDraftSource.mockClear();
    getPageAbilities.mockResolvedValueOnce({ write: false, illustrate: true });
    expect(await shown()).toBeUndefined();
    expect(getPageDraftSource).not.toHaveBeenCalled();
  });

  it("writing the empty pages (SS-247): only on a page with no words, for who may draft it, with enough story in the plan", async () => {
    const scope = { familyId: "fam-a", bookId: "book-a", childProfileId: null };
    const label = { text: "AI helper", kidText: "A computer helped with this." };
    const shown = async () => propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.emptyPages;
    const twelve = Array.from({ length: 12 }, (_, i) => ({ ...pages[0], id: `page-${i}`, position: i, text: "" }));
    const plan = { bookId: "book-a", structure: "junior_spine", answers: { hero: { kind: "typed", text: "Pip" } }, pageCount: 12, pageIdeas: { offered: null, chosen: ["Pip digs. What for?"] }, updatedAt: new Date(0) };
    listPages.mockResolvedValue(twelve);
    getStoryPlan.mockResolvedValue(plan);
    currentParent.mockResolvedValue(parentA);
    // Not someone who may have it drafted.
    expect(await shown()).toBeUndefined();
    aiHelperOpenFor.mockResolvedValue(true);
    getPageDraftSource.mockResolvedValue({ scope, pageId: "page-0", text: "" });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
    expect(await shown()).toEqual({ label });
    getStoryPlan.mockResolvedValue({ ...plan, pageIdeas: null });
    expect(await shown()).toBeUndefined();
    getStoryPlan.mockResolvedValue(plan);
    listPages.mockResolvedValue(twelve.map((p) => ({ ...p, text: "Pip dug." })));
    expect(await shown()).toBeUndefined();
  });

  it("labels words AI drafted (SS-247), read as the session's actor, and only on a page with words", async () => {
    const shown = async () => propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.draftedLabel;
    currentParent.mockResolvedValue(parentA);
    getPageDraftState.mockResolvedValue({ drafted: true, canUndo: true });
    listPages.mockResolvedValue([{ ...pages[0], id: "page-0", position: 0, text: "Pip dug." }]);
    expect(await shown()).toEqual({ text: "AI helper", kidText: "A computer helped with this." });
    expect(getPageDraftState).toHaveBeenCalledWith({ db, actor: parentA }, "page-0");
    // The undo (SS-248) is only for whoever may write here, and only when the server says there is one.
    const canUndo = async () => propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.canUndoDraft;
    expect(await canUndo()).toBe(true);
    const abilities = (await getPageAbilities()) as object;
    getPageAbilities.mockResolvedValueOnce({ ...abilities, write: false });
    expect(await canUndo()).toBe(false);
    getPageDraftState.mockResolvedValueOnce({ drafted: true, canUndo: false });
    expect(await canUndo()).toBe(false);
    getPageDraftState.mockClear();
    listPages.mockResolvedValue([{ ...pages[0], id: "page-0", position: 0, text: "" }]);
    expect(await shown()).toBeUndefined();
    expect(getPageDraftState).not.toHaveBeenCalled();
  });

  it("allowed: the family's characters (SS-75), read as the session's child, URLs and who may remove only", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, characters: true });
    listCharacters.mockResolvedValue([{ id: "character-1", imageUrl: "/media/c", expiresAt: new Date(0), savedAt: new Date(0), canRemove: true }]);
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(listCharacters).toHaveBeenCalledWith({ db, actor: childA }, media, "book-a");
    expect(props.page.characters).toEqual({ initial: [{ id: "character-1", imageUrl: "/media/c", canRemove: true }], limit: 60 });
  });

  it("denied: no library for a co-author or someone who can't draw here, and it isn't read", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-b", familyId: "fam-b" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, characters: false });
    let props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.characters).toBeUndefined();
    getPageAbilities.mockResolvedValue({ write: true, illustrate: false, characters: true });
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.characters).toBeUndefined();
    expect(listCharacters).not.toHaveBeenCalled();
  });

  it("denied: a library that can't be read keeps the route closed", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, characters: true });
    listCharacters.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeTruthy();
  });

  it("allowed: the book's paper drawings (SS-74) for whoever draws here, read as the session's child, with no URL until moderation passes", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true });
    listPaperDrawings.mockResolvedValue([
      { id: "paper-1", original: { url: null, hidden: true }, cleaned: { url: "/media/p", hidden: false }, canRemove: true, uploadedAt: new Date(0) },
    ]);
    let props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(listPaperDrawings).toHaveBeenCalledWith({ db, actor: childA }, media, "book-a");
    // Asked as the child on this page; the data-access layer checks the book's family's flag (packages/db paperDrawings.authz).
    expect(paperDrawingUploadOpen).toHaveBeenCalledWith({ db, actor: childA }, "page-0", paperDrawingUploadsOpen);
    // Off until the Images binding and the flag (SS-108 first): the tray shows, new uploads don't.
    expect(props.page.paperDrawings).toEqual({
      initial: [{ id: "paper-1", original: { url: null }, cleaned: { url: "/media/p" }, canRemove: true }],
      enabled: false,
    });
    paperDrawingUploadOpen.mockResolvedValue(true);
    props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.paperDrawings.enabled).toBe(true);
  });

  it("denied: no paper drawings for someone who can't draw here, and they aren't read; another family's book stays closed", async () => {
    currentParent.mockResolvedValue(parentA);
    getPageAbilities.mockResolvedValue({ write: true, illustrate: false });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.paperDrawings).toBeUndefined();
    expect(listPaperDrawings).not.toHaveBeenCalled();
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true });
    listPaperDrawings.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeTruthy();
  });

  it("allowed: a child who only draws this book gets the words locked (SS-87), asked as that child", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getPageAbilities.mockResolvedValue({ write: false, illustrate: true });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(getPageAbilities).toHaveBeenCalledWith({ db, actor: childA }, "page-0");
    expect(props.page).toMatchObject({ canWrite: false, canDraw: true });
  });

  it("allowed: the page's suggestions and who may decide them, read as the child (SS-90)", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    const one = { id: "sug-1", kind: "words", sticker: null, text: "The dragon flew home.", fromFamily: false, createdAt: new Date(0) };
    listSuggestions.mockResolvedValue([one]);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1"), searchParams: Promise.resolve({ suggestion: "dismissed" }) }));
    expect(listSuggestions).toHaveBeenCalledWith({ db, actor: childA }, "page-0");
    const raw = /data-suggestions="([^"]*)"/.exec(html)?.[1] ?? "{}";
    const props = JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    expect(props).toMatchObject({ bookId: "book-a", pageId: "page-0", number: 1, canSuggest: false, canDecide: true, canTakeWords: true, outcome: "dismissed" });
    expect(props.suggestions).toHaveLength(1);
  });

  it("allowed: the book's turn and who it can go to, read as the child (SS-89)", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getTurn.mockResolvedValue({ bookId: "book-a", next: { kind: "child", childProfileId: "child-a" }, pageNumber: 1, task: "draw", passedAt: new Date(0), isMine: true });
    listTurnCandidates.mockResolvedValue([{ person: { kind: "parent", parentUserId: "parent-a" }, name: "Testdad", isMe: false }]);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1"), searchParams: Promise.resolve({ turn: "passed" }) }));
    expect(getTurn).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(listTurnCandidates).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    const raw = /data-turn="([^"]*)"/.exec(html)?.[1] ?? "{}";
    const props = JSON.parse(raw.replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    expect(props).toMatchObject({ bookId: "book-a", number: 1, canPass: true, outcome: "passed", turn: { isMine: true, task: "draw" } });
    expect(props.candidates).toHaveLength(1);
  });

  it("allowed: the page's earlier versions load only when opened, read as the session's child (SS-76)", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    const historyProps = (html: string) =>
      JSON.parse((/data-history="([^"]*)"/.exec(html)?.[1] ?? "{}").replaceAll("&quot;", '"').replaceAll("&amp;", "&"));
    const closed = historyProps(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(loadPageHistory).not.toHaveBeenCalled();
    expect(closed).toMatchObject({ bookId: "book-a", pageId: "page-0", number: 1, versions: null });

    const one = { id: "pv-1", reason: "edit", when: "5 minutes ago", text: "Synthetic words before", imageUrl: null, canRestore: true };
    loadPageHistory.mockResolvedValue([one]);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1"), searchParams: Promise.resolve({ history: "1", restored: "ok" }) }));
    expect(loadPageHistory).toHaveBeenCalledWith({ db, actor: childA }, media, "page-0");
    expect(historyProps(html)).toMatchObject({ versions: [one], outcome: "ok" });
  });

  it("denied: versions that can't be read keep the route closed", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    loadPageHistory.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1"), searchParams: Promise.resolve({ history: "1" }) })).rejects.toBeTruthy();
  });

  it("denied: suggestions that can't be read keep the route closed", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    listSuggestions.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeTruthy();
  });

  it("denied: when the page's abilities can't be read, the route doesn't open", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    getPageAbilities.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeTruthy();
  });

  it("allowed: the kid-mode child opens page 1 of their book, read as that child, with the note, picture and Junior mode", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    for (const fn of [listPages, getStoryPlan]) expect(fn).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(loadPagePictureView).toHaveBeenCalledWith({ db, actor: childA }, media, "page-0");
    expect(props).toMatchObject({
      mode: "junior",
      page: { pageId: "page-0", number: 1, pageCount: 12, text: "Synthetic words", savedPictureUrl: "/media/token-1", note: "Meet your hero: Pip. Who are they?" },
    });
  });

  it("AI page ideas (SS-234): only the ones the author chose, labelled, next to their own card", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
    const ideas = Array.from({ length: 12 }, (_, i) => `Synthetic idea ${i + 1}?`);
    const saved = { bookId: "book-a", structure: "junior_spine", answers: { hero: { kind: "typed", text: "Pip" } }, pageCount: 12, updatedAt: new Date(0) };
    getStoryPlan.mockResolvedValue({ ...saved, pageIdeas: { offered: null, chosen: ideas } });
    const first = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(first).toMatchObject({ page: { note: "Meet your hero: Pip. Who are they?", idea: { text: "Synthetic idea 1?", label: { text: "AI helper" } } } });
    // Ideas still on offer never reach the page.
    getStoryPlan.mockResolvedValue({ ...saved, pageIdeas: { offered: { id: "offer-1", ideas }, chosen: null } });
    expect(JSON.stringify(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))))).not.toContain("Synthetic idea");
  });

  it("allowed: a parent opens a later page, with layers and no picture yet", async () => {
    currentParent.mockResolvedValue(parentA);
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "12") })));
    expect(props).toMatchObject({ mode: "explorer", page: { pageId: "page-11", number: 12 } });
    expect(props.page.savedPictureUrl).toBeUndefined();
    expect(getChildProfile).not.toHaveBeenCalled();
  });

  it("opens with the AI version chosen for the book over the drawing, labeled", async () => {
    currentParent.mockResolvedValue(parentA);
    const label = { text: "Polished with an AI helper", kidText: "AI helper" };
    loadPagePictureView.mockResolvedValue({
      pageId: "page-0",
      originalImageUrl: "/media/original",
      versions: [{ id: "v1", name: "Version 1", imageUrl: "/media/ai-1", inBook: true, label }],
      shownVersionId: "v1",
    });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page).toMatchObject({ savedPictureUrl: "/media/original", aiPicture: { imageUrl: "/media/ai-1", label } });
  });

  it("shows the note from an Explorer board plan", async () => {
    currentParent.mockResolvedValue(parentA);
    getStoryPlan.mockResolvedValue({
      bookId: "book-a",
      structure: "explorer_board",
      answers: {
        character: { name: "Nell", traits: "", wants: "" },
        setting: { place: "", when: "" },
        storyTypes: [],
        board: { beginning: [{ id: "c1", text: "The light goes dark" }], middle: [], end: [] },
      },
      pageCount: 12,
      updatedAt: new Date(0),
    });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.note).toBe("Meet Nell. The light goes dark");
  });

  it("allowed: voice typing (SS-72) for whoever may dictate here, once it is on for the book's family, checked as that child", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ ageBand: "5-8" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true, dictate: true });
    voiceTypingOpen.mockResolvedValue(true);
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") })));
    expect(props.page.voiceTyping).toBe(true);
    expect(authorizeDictation).toHaveBeenCalledWith({ db, actor: childA }, "page-0");
    expect(voiceTypingOpen).toHaveBeenCalledWith("fam-a");
    // Scribe mode is for parent sessions only: never asked for a child.
    expect(getScribeOptions).not.toHaveBeenCalled();
  });

  it("denied: no voice typing without page.dictate (no voice_input consent, can't write), while it is off, or when the check is refused", async () => {
    currentChild.mockResolvedValue(childA);
    getChildProfile.mockResolvedValue({ ageBand: "5-8" });
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true, dictate: false });
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.voiceTyping).toBe(false);
    expect(authorizeDictation).not.toHaveBeenCalled();
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true, dictate: true });
    voiceTypingOpen.mockResolvedValue(false);
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.voiceTyping).toBe(false);
    voiceTypingOpen.mockResolvedValue(true);
    authorizeDictation.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.voiceTyping).toBe(false);
  });

  it("allowed: scribe mode (SS-72) for the family's parent on a co-authored book, read as that parent", async () => {
    currentParent.mockResolvedValue(parentA);
    getScribeOptions.mockResolvedValue({ available: true, children: [{ childProfileId: "child-a", nickname: "Kid A" }], creditedChild: null, lockedToOther: false });
    const props = propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "2") })));
    expect(getScribeOptions).toHaveBeenCalledWith({ db, actor: parentA }, "page-1");
    expect(props.page.scribe).toEqual({ available: true, children: [{ childProfileId: "child-a", nickname: "Kid A" }], creditedChild: null, lockedToOther: false });
  });

  it("denied: no scribe mode where it doesn't apply, for a parent who can't write here, or another family", async () => {
    currentParent.mockResolvedValue(parentA);
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.scribe).toBeUndefined();
    getPageAbilities.mockResolvedValue({ write: false, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true });
    getScribeOptions.mockClear();
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.scribe).toBeUndefined();
    expect(getScribeOptions).not.toHaveBeenCalled();
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    listPages.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeInstanceOf(NotFound);
  });

  it("allowed (SS-84): Magic Polish for the kid-mode child who may draw, on a page with a drawing, at Full while it is switched on", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", nickname: "Kid A", ageBand: "5-8" });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
    aiHelperOpenFor.mockImplementation(async (feature: string) => feature === "magic_polish");
    getMagicPolishStatus.mockResolvedValue({ requestId: "req-1", pageId: "page-0", style: "close", status: "running", versionsSaved: 1, createdAt: new Date(0) });
    aiDemoModeOn.mockResolvedValue(true);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1") }));
    const props = propsOf(html);
    expect(aiHelperOpenFor).toHaveBeenCalledWith("magic_polish", "openai", "fam-a");
    expect(getMagicPolishStatus).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-0", feature: "magic_polish" });
    expect(props.page.pagePictures).toBeUndefined();
    expect(props.page.magicPolish).toEqual({
      label: { text: "AI helper", kidText: expect.any(String) },
      latest: { status: "running", versionsSaved: 1 },
      picture: { pageId: "page-0", originalImageUrl: "/media/token-1", versions: [], shownVersionId: null },
      madeBy: "Kid A",
    });
    // Never why a request failed, nor its ID.
    expect(JSON.stringify(props.page.magicPolish)).not.toContain("req-1");
    // Demo mode (SS-199) says so on the page.
    expect(html).toContain("Demo: synthetic data only");
  });

  it("denied (SS-84): no Magic Polish below Full, while switched off, for someone who can't draw here, or without consent", async () => {
    currentParent.mockResolvedValue(parentA);
    const full = { aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: null } };
    aiHelperOpenFor.mockResolvedValue(true);
    for (const aiLevel of ["off", "light"]) {
      getAiLevelForPage.mockResolvedValue({ ...full, aiLevel });
      expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.magicPolish).toBeUndefined();
    }
    getAiLevelForPage.mockResolvedValue(full);
    aiHelperOpenFor.mockResolvedValue(false);
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.magicPolish).toBeUndefined();
    aiHelperOpenFor.mockResolvedValue(true);
    // Page 2 has no drawing yet: the entry waits for the first one (Codex, PR #114); the server refuses until then.
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "2") }))).page.magicPolish).toMatchObject({ picture: { originalImageUrl: null } });
    getMagicPolishStatus.mockClear();
    getPageAbilities.mockResolvedValue({ write: true, illustrate: false, suggest: false, decideSuggestions: true, passTurn: true });
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.magicPolish).toBeUndefined();
    getPageAbilities.mockResolvedValue({ write: true, illustrate: true, suggest: false, decideSuggestions: true, passTurn: true });
    getAiLevelForPage.mockRejectedValue(new AccessDeniedError("consent_required"));
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.magicPolish).toBeUndefined();
    expect(getMagicPolishStatus).not.toHaveBeenCalled();
  });

  it("allowed (SS-237): page pictures for whoever may draw here, at Full while they are switched on, with the demo notice", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    getChildProfile.mockResolvedValue({ id: "child-a", nickname: "Kid A", ageBand: "5-8" });
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope: { familyId: "fam-a", bookId: "book-a", childProfileId: "child-a" } });
    aiHelperOpenFor.mockImplementation(async (feature: string) => feature === "page_picture");
    aiDemoModeOn.mockResolvedValue(true);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1") }));
    const { page } = propsOf(html);
    expect(page.magicPolish).toBeUndefined();
    expect(page.pagePictures).toMatchObject({ label: { text: "AI helper", kidText: "A computer made this picture." }, latest: null, madeBy: "Kid A" });
    expect(html).toContain("Demo: synthetic data only");
  });

  it("denied (SS-237): no page pictures below Full, while switched off, or for someone who can't draw here", async () => {
    currentParent.mockResolvedValue(parentA);
    const scope = { familyId: "fam-a", bookId: "book-a", childProfileId: null };
    const offered = async () => propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.pagePictures;
    aiHelperOpenFor.mockResolvedValue(true);
    getAiLevelForPage.mockResolvedValue({ aiLevel: "light", scope });
    expect(await offered()).toBeUndefined();
    getAiLevelForPage.mockResolvedValue({ aiLevel: "full", scope });
    expect(await offered()).toBeDefined();
    aiHelperOpenFor.mockResolvedValue(false);
    expect(await offered()).toBeUndefined();
    aiHelperOpenFor.mockResolvedValue(true);
    getPageAbilities.mockResolvedValue({ write: true, illustrate: false, suggest: false, decideSuggestions: true, passTurn: true });
    expect(await offered()).toBeUndefined();
  });

  it("cross-family (SS-84): another family's page offers no Magic Polish", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    aiHelperOpenFor.mockResolvedValue(true);
    getAiLevelForPage.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(propsOf(renderToStaticMarkup(await Page({ params: params("book-a", "1") }))).page.magicPolish).toBeUndefined();
    expect(getMagicPolishStatus).not.toHaveBeenCalled();
  });

  it("allowed (SS-122): who else is in the book, named for the session actor, with the book's page numbers", async () => {
    const names = [{ kind: "child", id: "child-a", name: "Kid A", avatar: "avatar-fox" }];
    listBookPeople.mockResolvedValue(names);
    for (const actor of [childA, parentA]) {
      currentChild.mockResolvedValue(actor.kind === "child" ? actor : null);
      currentParent.mockResolvedValue(parentA);
      getChildProfile.mockResolvedValue({ id: "child-a", ageBand: "5-8" });
      const presence = presenceOf(renderToStaticMarkup(await Page({ params: params("book-a", "3") })));
      expect(presence).toEqual({ pageId: "page-2", names, pageNumbers: Object.fromEntries(pages.map((p) => [p.id, p.position + 1])) });
      expect(listBookPeople).toHaveBeenLastCalledWith({ db, actor }, "book-a");
    }
  });

  it("denied (SS-122): a staff view never joins the book's room, so no names are loaded", async () => {
    currentParent.mockResolvedValue({ ...parentA, staffView: { staffId: "staff-1", viewId: "view-1" } });
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1") }));
    expect(presenceOf(html)).toBeNull();
    expect(listBookPeople).not.toHaveBeenCalled();
  });

  it("cross-family (SS-122): another family's book loads no names", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    listPages.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeInstanceOf(NotFound);
    expect(listBookPeople).not.toHaveBeenCalled();
  });

  it("allowed: a book with no pages yet points to its plan (SS-243), read as the child; any other number is not found", async () => {
    currentChild.mockResolvedValue(childA);
    listPages.mockResolvedValue([]);
    const html = renderToStaticMarkup(await Page({ params: params("book-a", "1") }));
    expect(listPages).toHaveBeenCalledWith({ db, actor: childA }, "book-a");
    expect(html).toContain("No pages yet");
    expect(html).toContain('href="/books/book-a/plan"');
    expect(getPageAbilities).not.toHaveBeenCalled();
    await expect(Page({ params: params("book-a", "2") })).rejects.toBeInstanceOf(NotFound);
  });

  it("denied: signed out reads nothing", async () => {
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeInstanceOf(Redirected);
    expect(listPages).not.toHaveBeenCalled();
  });

  it("cross-family: another family's book is not found, and so is a page out of range", async () => {
    currentParent.mockResolvedValue({ ...parentA, parentUserId: "parent-c", familyId: "fam-c" });
    listPages.mockRejectedValue(new AccessDeniedError("outside_family"));
    await expect(Page({ params: params("book-a", "1") })).rejects.toBeInstanceOf(NotFound);
    listPages.mockResolvedValue(pages);
    for (const n of ["0", "13", "x", "1.5"]) await expect(Page({ params: params("book-a", n) })).rejects.toBeInstanceOf(NotFound);
  });
});
