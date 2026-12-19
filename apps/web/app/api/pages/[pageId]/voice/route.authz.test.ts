import { beforeEach, describe, expect, it, vi } from "vitest";

// Route authorization test for POST /api/pages/<pageId>/voice (SS-72, voice
// typing). The actor is the verified session (the kid-mode child first, else
// the parent); the data-access layer checks `page.dictate` (may write the
// page, VPC, the voice_input toggle), tested in
// packages/db/test/access/voiceTyping.authz.test.ts. The speech service is a
// fake: no vendor, no audio of anyone. The "clip" is synthetic bytes.

const currentChild = vi.fn();
const currentParent = vi.fn();
const authorizeDictation = vi.fn();
const recordDictation = vi.fn();
const consumeDictationQuota = vi.fn();
const enabledFor = vi.fn();
const transcribe = vi.fn();
const log = vi.fn();
const db = { synthetic: true };

vi.mock("@/lib/auth", () => ({ currentChild: () => currentChild(), currentParent: () => currentParent() }));
vi.mock("@/lib/bindings", () => ({ getBindings: async () => ({ db, appEnv: "local" }) }));
vi.mock("@/lib/log", () => ({
  serverLog: { log: (...args: unknown[]) => log(...args) },
  errorName: (e: unknown) => (e instanceof Error ? e.name : "unknown"),
}));
vi.mock("@/lib/voice/server", () => ({
  speechToTextFor: async () => ({ enabledFor: (...a: unknown[]) => enabledFor(...a), transcribe: (...a: unknown[]) => transcribe(...a) }),
}));
vi.mock("@storybook-studio/db/access", async (original) => ({
  ...(await original<typeof import("@storybook-studio/db/access")>()),
  authorizeDictation: (...args: unknown[]) => authorizeDictation(...args),
  recordDictation: (...args: unknown[]) => recordDictation(...args),
  consumeDictationQuota: (...args: unknown[]) => consumeDictationQuota(...args),
}));

const { AccessDeniedError } = await import("@storybook-studio/db/access");
const { POST } = await import("./route");

const childA = { kind: "child", childProfileId: "child-a", familyId: "fam-a", parentUserId: "parent-a" } as const;
const parentA = { kind: "parent", parentUserId: "parent-a", familyId: "fam-a", grownUpPinVerified: false } as const;
const parentC = { kind: "parent", parentUserId: "parent-c", familyId: "fam-c", grownUpPinVerified: false } as const;
const clip = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]);

function post({ pageId = "page-a", origin = "http://localhost:3000", type = "audio/wav", body = clip as BodyInit }: { pageId?: string; origin?: string; type?: string; body?: BodyInit } = {}) {
  return POST(
    new Request(`http://localhost:3000/api/pages/${pageId}/voice`, { method: "POST", headers: { origin, "content-type": type }, body }),
    { params: Promise.resolve({ pageId }) },
  );
}

beforeEach(() => {
  for (const fn of [currentChild, currentParent, authorizeDictation, recordDictation, consumeDictationQuota, enabledFor, transcribe, log]) fn.mockReset();
  consumeDictationQuota.mockResolvedValue({ allowed: true });
  currentChild.mockResolvedValue(null);
  currentParent.mockResolvedValue(null);
  authorizeDictation.mockResolvedValue({ familyId: "fam-a", bookId: "book-a" });
  enabledFor.mockResolvedValue(true);
  transcribe.mockResolvedValue({ outcome: "text", text: "Synthetic dictated words", provider: "azure-speech", model: "synthetic-model" });
  recordDictation.mockResolvedValue(undefined);
});

describe("POST /api/pages/[pageId]/voice: allowed", () => {
  it("transcribes the kid-mode child's clip, as the session's child, logs the use and returns the words", async () => {
    currentChild.mockResolvedValue(childA);
    const response = await post();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, text: "Synthetic dictated words" });
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(authorizeDictation).toHaveBeenCalledWith({ db, actor: childA }, "page-a");
    expect(enabledFor).toHaveBeenCalledWith("fam-a");
    expect(transcribe.mock.calls[0]?.[0]).toEqual(clip);
    expect(transcribe.mock.calls[0]?.[1]).toBe("fam-a");
    expect(recordDictation).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a", provider: "azure-speech", model: "synthetic-model", occurredAt: expect.any(Date) });
  });

  it("lets the family's parent dictate (scribe mode), as the session's parent", async () => {
    currentParent.mockResolvedValue(parentA);
    expect((await post()).status).toBe(200);
    expect(authorizeDictation).toHaveBeenCalledWith({ db, actor: parentA }, "page-a");
  });

  it("never logs the words or the clip", async () => {
    currentChild.mockResolvedValue(childA);
    await post();
    expect(JSON.stringify(log.mock.calls)).not.toContain("Synthetic dictated words");
    expect(JSON.stringify(log.mock.calls)).not.toContain("page-a");
  });
});

describe("POST /api/pages/[pageId]/voice: denied", () => {
  it("refuses a cross-site request and the wrong content type before reading the session", async () => {
    currentChild.mockResolvedValue(childA);
    expect((await post({ origin: "https://evil.example" })).status).toBe(403);
    expect((await post({ type: "text/plain" })).status).toBe(415);
    expect(authorizeDictation).not.toHaveBeenCalled();
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("refuses a signed-out request", async () => {
    const response = await post();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ ok: false, reason: "signed_out" });
    expect(authorizeDictation).not.toHaveBeenCalled();
  });

  it("refuses another family's parent (cross-family) without sending audio anywhere", async () => {
    currentParent.mockResolvedValue(parentC);
    authorizeDictation.mockRejectedValue(new AccessDeniedError("outside_family"));
    const response = await post();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
    expect(transcribe).not.toHaveBeenCalled();
    expect(recordDictation).not.toHaveBeenCalled();
  });

  it("refuses without the voice typing consent, with the same friendly answer", async () => {
    currentChild.mockResolvedValue(childA);
    authorizeDictation.mockRejectedValue(new AccessDeniedError("consent_required"));
    const response = await post();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ ok: false, reason: "unavailable" });
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("sends nothing while voice typing is off for the family (flag off or no signed vendor: today)", async () => {
    currentChild.mockResolvedValue(childA);
    enabledFor.mockResolvedValue(false);
    const response = await post();
    expect(response.status).toBe(503);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("refuses a clip over 60 seconds without sending it", async () => {
    currentChild.mockResolvedValue(childA);
    const response = await post({ body: new Uint8Array(2_000_000) });
    expect(response.status).toBe(413);
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("refuses a malformed page ID", async () => {
    currentChild.mockResolvedValue(childA);
    expect((await post({ pageId: "../etc" })).status).toBe(404);
    expect(authorizeDictation).not.toHaveBeenCalled();
  });

  it("withholds the words when the use can't be logged (consent withdrawn mid-call)", async () => {
    currentChild.mockResolvedValue(childA);
    recordDictation.mockRejectedValue(new AccessDeniedError("consent_required"));
    const response = await post();
    expect(response.status).toBe(403);
    expect(JSON.stringify(await response.json())).not.toContain("Synthetic dictated words");
  });

  it("refuses a clip over voice typing's rate limit without sending it (code-review, PR #92)", async () => {
    currentChild.mockResolvedValue(childA);
    consumeDictationQuota.mockResolvedValue({ allowed: false });
    const response = await post();
    expect(response.status).toBe(429);
    expect(consumeDictationQuota).toHaveBeenCalledWith({ db, actor: childA }, "page-a");
    expect(transcribe).not.toHaveBeenCalled();
  });

  it("logs a clip the vendor heard with no words too, and withholds the answer if the log is refused (code-review, PR #92)", async () => {
    currentChild.mockResolvedValue(childA);
    transcribe.mockResolvedValueOnce({ outcome: "no_speech", provider: "azure-speech", model: "synthetic-model" });
    expect(await (await post()).json()).toEqual({ ok: false, reason: "no_speech" });
    expect(recordDictation).toHaveBeenCalledWith({ db, actor: childA }, { pageId: "page-a", provider: "azure-speech", model: "synthetic-model", occurredAt: expect.any(Date) });
    transcribe.mockResolvedValueOnce({ outcome: "no_speech", provider: "azure-speech", model: "synthetic-model" });
    recordDictation.mockRejectedValueOnce(new AccessDeniedError("consent_required"));
    expect((await post()).status).toBe(403);
  });

  it("answers a bad clip kindly", async () => {
    currentChild.mockResolvedValue(childA);
    recordDictation.mockClear();
    transcribe.mockResolvedValueOnce({ outcome: "rejected", reason: "wrong_format" });
    const bad = await post();
    expect(bad.status).toBe(422);
    expect(await bad.json()).toEqual({ ok: false, reason: "try_again" });
    expect(recordDictation).not.toHaveBeenCalled();
  });
});
