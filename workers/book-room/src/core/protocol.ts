import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import { z } from "zod";

// The room's wire protocol (SS-121), shared by the Durable Object and the
// client (`@storybook-studio/book-room/client`).
//
// Binary frames carry Yjs sync messages, the same framing as y-protocols'
// sync protocol: a message type (0, sync), then step 1 (a state vector),
// step 2 (the missing changes) or an update. Nothing else is accepted in
// binary: no awareness protocol, so no free-form state can pass between
// people (no chat, CLAUDE.md).
//
// Text frames carry small JSON control messages, validated with zod on both
// ends. The client may only say which page it is on; the room answers with
// who is in the book (person IDs the family already sees credited, no
// names), whether the person may edit, and short notices.

export const messageSync = 0;
export const syncStep1 = 0;
export const syncStep2 = 1;
export const syncUpdate = 2;

export type SyncMessage =
  | { readonly kind: "step1"; readonly stateVector: Uint8Array }
  | { readonly kind: "step2"; readonly update: Uint8Array }
  | { readonly kind: "update"; readonly update: Uint8Array };

export function encodeSync(message: SyncMessage): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, messageSync);
  switch (message.kind) {
    case "step1":
      encoding.writeVarUint(encoder, syncStep1);
      encoding.writeVarUint8Array(encoder, message.stateVector);
      break;
    case "step2":
      encoding.writeVarUint(encoder, syncStep2);
      encoding.writeVarUint8Array(encoder, message.update);
      break;
    case "update":
      encoding.writeVarUint(encoder, syncUpdate);
      encoding.writeVarUint8Array(encoder, message.update);
      break;
  }
  return encoding.toUint8Array(encoder);
}

/** A binary frame as a sync message, or null when it is anything else (the room refuses it). */
export function decodeSync(data: Uint8Array): SyncMessage | null {
  try {
    const decoder = decoding.createDecoder(data);
    if (decoding.readVarUint(decoder) !== messageSync) return null;
    const step = decoding.readVarUint(decoder);
    const payload = decoding.readVarUint8Array(decoder);
    if (decoding.hasContent(decoder)) return null;
    switch (step) {
      case syncStep1:
        return { kind: "step1", stateVector: payload };
      case syncStep2:
        return { kind: "step2", update: payload };
      case syncUpdate:
        return { kind: "update", update: payload };
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** A page ID as D1 makes them (a UUID); also what a page's root in the document is named after. */
export const pageIdSchema = z.string().regex(/^[A-Za-z0-9-]{1,64}$/);

/** The only message a client sends as text: which page it has open (or none). */
export const clientMessage = z.strictObject({
  type: z.literal("presence"),
  pageId: pageIdSchema.nullable(),
});
export type ClientMessage = z.infer<typeof clientMessage>;

/** Someone in the room, by the person ID the family already has (a parent or a child profile). */
export const personKey = z.strictObject({
  kind: z.enum(["parent", "child"]),
  id: z.string().min(1).max(64),
});
export type PersonKey = z.infer<typeof personKey>;

/**
 * read_only: this person may only watch. too_large: the book's document is
 * full. page_too_long: the change would take a page past the words D1 keeps
 * for it. rate_limited: too much, too fast. refused: the change touches a
 * page this person may not edit, or doesn't fit the editor's schema.
 */
export const noticeCodes = ["read_only", "too_large", "page_too_long", "rate_limited", "refused"] as const;

export const serverMessage = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("access"),
    you: personKey,
    canEdit: z.boolean(),
    /** Pages this person may change; the others are shown read-only. */
    editablePageIds: z.array(pageIdSchema),
  }),
  z.strictObject({
    type: z.literal("presence"),
    people: z.array(z.strictObject({ person: personKey, pageId: pageIdSchema.nullable() })),
  }),
  z.strictObject({ type: z.literal("notice"), code: z.enum(noticeCodes) }),
]);
export type ServerMessage = z.infer<typeof serverMessage>;

/**
 * Why the room closed a socket. 4401 and 4403: open a new socket, which is
 * checked afresh (and refused if access really ended). 4410: the book is
 * gone. 4400, 4413, 4429: the client sent something it shouldn't. 4409:
 * the room refused one of this client's changes, so its document now holds
 * history the room will never have; every later change would build on it.
 * The client stops, and the app starts again with a fresh document.
 */
export const closeCodes = {
  sessionEnded: 4401,
  denied: 4403,
  gone: 4410,
  invalid: 4400,
  tooLarge: 4413,
  rateLimited: 4429,
  outOfStep: 4409,
} as const;

/** The name of a page's root in the book's Yjs document: a Y.XmlFragment the editor binds to (TipTap Collaboration `field`). */
export function pageRootName(pageId: string): string {
  return `page:${pageId}`;
}

export function pageIdOfRoot(name: string): string | null {
  if (!name.startsWith("page:")) return null;
  const id = name.slice("page:".length);
  return pageIdSchema.safeParse(id).success ? id : null;
}
