import { beforeEach, describe, expect, it, vi } from "vitest";

// Authorization test for the character library's server actions (SS-75).
// The actor always comes from the verified session (the kid-mode child
// first, else the parent), never from the input. The data-access layer
// decides: page.read and character.create (VPC, the family only) to save,
// character.list to list, asset.delete to remove, tested against a local D1
// and R2 in packages/db (characters.authz). Refusals come back as one
// generic outcome. Synthetic data only.

const currentChild = vi.fn();
const currentParent = vi.fn();
const createCharacterUpload = vi.fn();
const listCharacters = vi.fn();
const deleteCharacter = vi.fn();
const log = vi.fn();
const db = { synthetic: true };
const media = { bucket: { synthetic: true }, signingSecret: "synthetic" };
vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, media, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({ serverLog: { log: (...args: unknown[]) => log(...args) }, errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown") }));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  createCharacterUpload: (...args: unknown[]) => createCharacterUpload(...args),
  listCharacters: (...args: unknown[]) => listCharacters(...args),
  deleteCharacter: (...args: unknown[]) => deleteCharacter(...args),
}));

const { AccessDeniedError, DeletionOnHoldError } = await import("@storybook-studio/db/access");
const { listCharactersAction, removeCharacterAction, startCharacterSaveAction } = await import("./characterActions");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;

beforeEach(() => {
  for (const fn of [currentChild, currentParent, createCharacterUpload, listCharacters, deleteCharacter, log]) fn.mockReset();
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
});

describe("startCharacterSaveAction", () => {
  it("allowed: the kid-mode child gets a PNG upload URL for a character from the page, as themselves", async () => {
    currentChild.mockResolvedValue(childA);
    currentParent.mockResolvedValue(parentA);
    createCharacterUpload.mockResolvedValue({ characterId: "character-1", url: "/media/token", expiresAt: new Date(0) });
    expect(await startCharacterSaveAction({ pageId: "page-1", byteSize: 1234 })).toEqual({ ok: true, characterId: "character-1", url: "/media/token" });
    expect(createCharacterUpload).toHaveBeenCalledWith({ db, actor: childA }, media, "page-1", { contentType: "image/png", byteSize: 1234 });
  });

  it("denied: signed out gets nothing", async () => {
    expect(await startCharacterSaveAction({ pageId: "page-1", byteSize: 1 })).toEqual({ ok: false, reason: "signed_out" });
    expect(createCharacterUpload).not.toHaveBeenCalled();
  });

  it("cross-family, a co-author and no consent: the refusal comes back generic, logging only the error name", async () => {
    currentParent.mockResolvedValue(parentC);
    for (const reason of ["outside_family", "consent_required"] as const) {
      createCharacterUpload.mockRejectedValueOnce(new AccessDeniedError(reason));
      expect(await startCharacterSaveAction({ pageId: "page-1", byteSize: 1 })).toEqual({ ok: false, reason: "failed" });
    }
    expect(log).toHaveBeenCalledWith("warn", "character.save_refused", { error: "AccessDeniedError" });
  });

  it("refuses bad input without reading the session: no page, too big, another type, an actor in the input", async () => {
    for (const input of [{ byteSize: 1 }, { pageId: "page-1", byteSize: 5 * 1024 * 1024 }, { pageId: "page-1", byteSize: 1, contentType: "image/svg+xml" }, { pageId: "page-1", byteSize: 1, actor: parentA }, null]) {
      expect(await startCharacterSaveAction(input)).toEqual({ ok: false, reason: "failed" });
    }
    expect(currentChild).not.toHaveBeenCalled();
  });
});

describe("listCharactersAction", () => {
  it("allowed: lists the family's characters as the session's parent, URLs and who may remove only", async () => {
    currentParent.mockResolvedValue(parentA);
    listCharacters.mockResolvedValue([{ id: "character-1", imageUrl: "/media/t", expiresAt: new Date(0), savedAt: new Date(0), canRemove: true }]);
    expect(await listCharactersAction({ bookId: "book-a" })).toEqual({ ok: true, characters: [{ id: "character-1", imageUrl: "/media/t", canRemove: true }] });
    expect(listCharacters).toHaveBeenCalledWith({ db, actor: parentA }, media, "book-a");
  });

  it("denied: signed out gets nothing; another family gets the generic refusal", async () => {
    expect(await listCharactersAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    listCharacters.mockRejectedValue(new AccessDeniedError("outside_family"));
    expect(await listCharactersAction({ bookId: "book-a" })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "character.list_refused", { error: "AccessDeniedError" });
  });

  it("refuses bad input", async () => {
    expect(await listCharactersAction({ bookId: "" })).toEqual({ ok: false, reason: "failed" });
    expect(await listCharactersAction({ bookId: "book-a", familyId: "fam-a" })).toEqual({ ok: false, reason: "failed" });
    expect(listCharacters).not.toHaveBeenCalled();
  });
});

describe("removeCharacterAction", () => {
  it("allowed: the child removes a character as themselves", async () => {
    currentChild.mockResolvedValue(childA);
    deleteCharacter.mockResolvedValue(undefined);
    expect(await removeCharacterAction({ characterId: "character-1" })).toEqual({ ok: true });
    expect(deleteCharacter).toHaveBeenCalledWith({ db, actor: childA }, media.bucket, "character-1");
  });

  it("denied: signed out, a sibling's or another family's character, and a legal hold all come back generic", async () => {
    expect(await removeCharacterAction({ characterId: "character-1" })).toEqual({ ok: false, reason: "signed_out" });
    currentParent.mockResolvedValue(parentC);
    deleteCharacter.mockRejectedValueOnce(new AccessDeniedError("outside_family"));
    expect(await removeCharacterAction({ characterId: "character-1" })).toEqual({ ok: false, reason: "failed" });
    deleteCharacter.mockRejectedValueOnce(new DeletionOnHoldError());
    expect(await removeCharacterAction({ characterId: "character-1" })).toEqual({ ok: false, reason: "failed" });
    expect(log).toHaveBeenCalledWith("warn", "character.remove_refused", { error: "DeletionOnHoldError" });
  });

  it("refuses bad input", async () => {
    expect(await removeCharacterAction({ characterId: 7 })).toEqual({ ok: false, reason: "failed" });
    expect(deleteCharacter).not.toHaveBeenCalled();
  });
});
