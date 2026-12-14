import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { pageText, setPageText, touchedPages } from "../src/core/document";
import { gcUpdate } from "./helpers";
import { clientMessage, decodeSync, encodeSync, pageIdOfRoot, pageRootName, serverMessage } from "../src/core/protocol";

// The checks on every change sent to a room (SS-121), and the wire protocol.

/** A server doc and a client doc in sync; returns the update the client's `edit` makes. */
function setup(seed: (doc: Y.Doc) => void = () => undefined) {
  const server = new Y.Doc();
  seed(server);
  const client = new Y.Doc();
  Y.applyUpdate(client, Y.encodeStateAsUpdate(server));
  const edit = (fn: (doc: Y.Doc) => void): Uint8Array => {
    const before = Y.encodeStateVector(client);
    fn(client);
    return Y.encodeStateAsUpdate(client, before);
  };
  return { server, client, edit };
}

/** A raw value at a page root (a fresh pair, where the root isn't a fragment yet). */
let rawPair: ReturnType<typeof setup> | null = null;
const s2Raw = () => {
  rawPair = setup();
  return rawPair.server;
};
const rawEdit = () => (rawPair as ReturnType<typeof setup>).edit((doc) => doc.getArray("page:p9").insert(0, ["raw value"]));

describe("touchedPages", () => {
  it("finds the page of a new paragraph, of typing inside one, and of a deletion", () => {
    const { server, edit } = setup((doc) => setPageText(doc, "p1", "Hello", "seed"));
    const typed = edit((doc) => {
      const text = (doc.getXmlFragment("page:p1").get(0) as Y.XmlElement).get(0) as Y.XmlText;
      text.insert(5, " there");
    });
    expect(touchedPages(server, typed)).toEqual(new Set(["p1"]));
    const added = edit((doc) => doc.getXmlFragment("page:p2").insert(0, [new Y.XmlElement("paragraph")]));
    expect(touchedPages(server, added)).toEqual(new Set(["p2"]));
    // The room has the changes above by the time a deletion of them arrives.
    Y.applyUpdate(server, typed);
    Y.applyUpdate(server, added);
    const deleted = edit((doc) => doc.getXmlFragment("page:p1").delete(0, 1));
    expect(touchedPages(server, deleted)).toEqual(new Set(["p1"]));
  });

  it("finds every page a change spans", () => {
    const { server, edit } = setup();
    const both = edit((doc) =>
      doc.transact(() => {
        doc.getXmlFragment("page:p1").insert(0, [new Y.XmlElement("paragraph")]);
        doc.getXmlFragment("page:p2").insert(0, [new Y.XmlElement("paragraph")]);
      }),
    );
    expect(touchedPages(server, both)).toEqual(new Set(["p1", "p2"]));
  });

  it("refuses roots that aren't pages, map keys at a root, and content an editor never sends", () => {
    const { server, edit } = setup();
    expect(touchedPages(server, edit((doc) => doc.getMap("chat").set("hi", "synthetic")))).toBeNull();
    expect(touchedPages(server, edit((doc) => doc.getText("free").insert(0, "synthetic")))).toBeNull();
    expect(touchedPages(server, edit((doc) => doc.getXmlFragment("page:has spaces").insert(0, [new Y.XmlElement("p")])))).toBeNull();
    // Nothing the editor's schema (paragraphs of text) doesn't have: no attributes, marks, raw values or other elements.
    const attribute = edit((doc) => {
      const paragraph = new Y.XmlElement("paragraph");
      doc.getXmlFragment("page:p1").insert(0, [paragraph]);
      paragraph.setAttribute("note", "synthetic");
    });
    expect(touchedPages(server, attribute)).toBeNull();
    const { server: s3, edit: e3 } = setup((doc) => setPageText(doc, "p1", "Hello", "seed"));
    const mark = e3((doc) => ((doc.getXmlFragment("page:p1").get(0) as Y.XmlElement).get(0) as Y.XmlText).format(0, 2, { note: "synthetic" }));
    expect(touchedPages(s3, mark)).toBeNull();
    expect(touchedPages(s3, e3((doc) => doc.getXmlFragment("page:p1").insert(0, [new Y.XmlElement("script")])))).toBeNull();
    expect(touchedPages(s3, e3((doc) => doc.getXmlFragment("page:p1").insert(0, [new Y.XmlText("loose")])))).toBeNull();
    expect(touchedPages(s2Raw(), rawEdit())).toBeNull();
    const { server: s2, edit: e2 } = setup();
    expect(touchedPages(s2, e2((doc) => doc.getArray("page:p1").insert(0, [new Y.Doc()])))).toBeNull();
    expect(touchedPages(s2, e2((doc) => doc.getArray("page:p2").insert(0, [new Uint8Array([1, 2])])))).toBeNull();
  });

  it("refuses a deletion that reaches past what the room has (it would apply to later, unchecked changes)", () => {
    const { server } = setup((doc) => setPageText(doc, "p1", "Hello", "seed"));
    const author = new Y.Doc();
    Y.applyUpdate(author, Y.encodeStateAsUpdate(server));
    // The author types more; the room hasn't received it yet.
    const before = Y.encodeStateVector(author);
    ((author.getXmlFragment("page:p1").get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(5, " later words");
    const future = Y.encodeStateAsUpdate(author, before);
    const decoded = Y.decodeUpdate(future);
    const item = decoded.structs[0] as Y.Item;
    // A deletion-only update for those not-yet-known clocks.
    const ds = new Y.Doc();
    const deletion = (() => {
      const scratch = new Y.Doc();
      Y.applyUpdate(scratch, Y.encodeStateAsUpdate(author));
      const sv = Y.encodeStateVector(scratch);
      ((scratch.getXmlFragment("page:p1").get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 12);
      return Y.encodeStateAsUpdate(scratch, sv);
    })();
    void ds;
    expect(item.id.clock).toBeGreaterThanOrEqual(Y.getState(server.store, item.id.client));
    expect(Y.decodeUpdate(deletion).ds.clients.size).toBe(1);
    expect(touchedPages(server, deletion)).toBeNull();
    // Once the room has the words, the same deletion is placeable (on p1).
    Y.applyUpdate(server, future);
    expect(touchedPages(server, deletion)).toEqual(new Set(["p1"]));
  });

  it("places an update's copies of structs the room already has where they really are, not where the copy says", () => {
    // The room: page p1 (protected) has a paragraph made by client 1.
    const server = new Y.Doc();
    server.clientID = 1;
    setPageText(server, "p1", "Hello", "seed");
    // A forged copy of client 1's first struct, claiming it is a paragraph on p2...
    const forger = new Y.Doc();
    forger.clientID = 1;
    forger.getXmlFragment("page:p2").insert(0, [new Y.XmlElement("paragraph")]);
    const forged = Y.encodeStateAsUpdate(forger);
    // ...and new text inside "that paragraph", from another client.
    const writer = new Y.Doc();
    writer.clientID = 2;
    Y.applyUpdate(writer, forged);
    const sv = Y.encodeStateVector(writer);
    (writer.getXmlFragment("page:p2").get(0) as Y.XmlElement).insert(0, [new Y.XmlText("sneaky")]);
    const attack = Y.mergeUpdates([forged, Y.encodeStateAsUpdate(writer, sv)]);
    // The new text would land in p1's real paragraph, so p1 is what it touches.
    expect(touchedPages(server, attack)).toEqual(new Set(["p1"]));
  });

  it("doesn't count deletions the room already applied (a reconnect's full delete set)", () => {
    const server = new Y.Doc();
    setPageText(server, "p1", "Hello world", "seed");
    ((server.getXmlFragment("page:p1").get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(5, 6);
    const coAuthor = new Y.Doc();
    Y.applyUpdate(coAuthor, Y.encodeStateAsUpdate(server));
    // Offline, on their own page only.
    coAuthor.getXmlFragment("page:p2").insert(0, [new Y.XmlElement("paragraph")]);
    const reply = Y.encodeStateAsUpdate(coAuthor, Y.encodeStateVector(server));
    expect(Y.decodeUpdate(reply).ds.clients.size).toBeGreaterThan(0);
    expect(touchedPages(server, reply)).toEqual(new Set(["p2"]));
  });

  it("refuses a GC range over clocks the room doesn't have yet, and lets an already-integrated one pass", () => {
    const server = new Y.Doc();
    server.clientID = 7;
    setPageText(server, "p1", "Hello", "seed");
    const state = Y.getState(server.store, 7);
    expect(touchedPages(server, gcUpdate(7, state, 5))).toBeNull();
    expect(touchedPages(server, gcUpdate(7, 0, state))).toEqual(new Set());
  });

  it("refuses garbage and accepts an empty update", () => {
    const { server } = setup();
    expect(touchedPages(server, new Uint8Array([9, 9, 9, 9]))).toBeNull();
    expect(touchedPages(server, Y.encodeStateAsUpdate(new Y.Doc()))).toEqual(new Set());
  });
});

describe("page text", () => {
  it("round-trips the words, one paragraph per line, as the editor saves them", () => {
    const doc = new Y.Doc();
    setPageText(doc, "p1", "First line\n\nThird line", "seed");
    expect(pageText(doc, "p1")).toBe("First line\n\nThird line");
    setPageText(doc, "p1", "Replaced", "seed");
    expect(pageText(doc, "p1")).toBe("Replaced");
    expect(pageText(doc, "missing")).toBe("");
  });
});

describe("protocol", () => {
  it("encodes and decodes the three sync messages", () => {
    const payload = new Uint8Array([1, 2, 3]);
    expect(decodeSync(encodeSync({ kind: "step1", stateVector: payload }))).toEqual({ kind: "step1", stateVector: payload });
    expect(decodeSync(encodeSync({ kind: "step2", update: payload }))).toEqual({ kind: "step2", update: payload });
    expect(decodeSync(encodeSync({ kind: "update", update: payload }))).toEqual({ kind: "update", update: payload });
  });

  it("rejects awareness messages, unknown steps, trailing bytes and garbage", () => {
    expect(decodeSync(new Uint8Array([1, 0]))).toBeNull();
    expect(decodeSync(new Uint8Array([0, 7, 0]))).toBeNull();
    expect(decodeSync(new Uint8Array([...encodeSync({ kind: "update", update: new Uint8Array([1]) }), 5]))).toBeNull();
    expect(decodeSync(new Uint8Array([]))).toBeNull();
  });

  it("validates control messages strictly (zod)", () => {
    expect(clientMessage.safeParse({ type: "presence", pageId: "p-1" }).success).toBe(true);
    expect(clientMessage.safeParse({ type: "presence", pageId: null }).success).toBe(true);
    expect(clientMessage.safeParse({ type: "presence", pageId: "p-1", text: "hi" }).success).toBe(false);
    expect(clientMessage.safeParse({ type: "presence", pageId: "has spaces" }).success).toBe(false);
    expect(clientMessage.safeParse({ type: "chat", text: "hi" }).success).toBe(false);
    expect(serverMessage.safeParse({ type: "notice", code: "read_only" }).success).toBe(true);
    expect(serverMessage.safeParse({ type: "notice", code: "anything" }).success).toBe(false);
  });

  it("names page roots after the page ID", () => {
    expect(pageRootName("abc-1")).toBe("page:abc-1");
    expect(pageIdOfRoot("page:abc-1")).toBe("abc-1");
    expect(pageIdOfRoot("notes")).toBeNull();
    expect(pageIdOfRoot("page:")).toBeNull();
  });
});
