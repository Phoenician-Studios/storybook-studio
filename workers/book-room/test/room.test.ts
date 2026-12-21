import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { BookRoomClient } from "../src/client";
import { encodeSync } from "../src/core/protocol";
import { maxBytesPerWindow, maxControlBytes, maxMessagesPerWindow, maxPageTextLength, maxSyncBytes, maxSnapshots, recheckIntervalMs, snapshotIntervalMs } from "../src/core/limits";
import { maxWriteBackRetries } from "../src/core/room";
import { accessFor, bookId, forgeBeside, gcUpdate, childTicket, pageChild, pageParent, parentTicket, TestRoom } from "./helpers";

// The live editing room (SS-121): RoomCore with its real SQLite store
// (node:sqlite), real Yjs documents on two or more simulated devices, and a
// wire that delivers messages only when drained, so edits made before a drain
// are concurrent. Synthetic text and IDs only.

function errorNamed(name: string, reason?: string): Error {
  const error = new Error("synthetic") as Error & { reason?: string };
  error.name = name;
  if (reason !== undefined) error.reason = reason;
  return error;
}

describe("concurrent editing", () => {
  it("merges edits two devices make at the same time on the same page, without losing either", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent], { [pageParent]: "Once" }));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageParent]: "Once" }));
    a.connect();
    b.connect();
    await room.drain();
    expect(a.text(pageParent)).toBe("Once");
    expect(b.text(pageParent)).toBe("Once");

    // Both type before either hears from the other.
    a.type(pageParent, " upon a time");
    b.type(pageParent, " there was a fox");
    await room.drain();

    expect(a.text(pageParent)).toBe(b.text(pageParent));
    expect(a.text(pageParent)).toContain(" upon a time");
    expect(a.text(pageParent)).toContain(" there was a fox");
    expect(a.text(pageParent).startsWith("Once")).toBe(true);
  });

  it("merges edits made offline when the device reconnects (take-turns editing)", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    b.connect();
    await room.drain();

    // B goes offline and keeps writing; A writes meanwhile.
    b.socket?.close(1006);
    await room.drain();
    b.type(pageChild, "Offline words.");
    a.type(pageChild, "Online words.");
    await room.drain();
    expect(a.text(pageChild)).not.toContain("Offline");

    // B reconnects (its backoff timer fires): the room's step 1, B's step 2.
    b.retries.shift()?.();
    await room.drain();
    expect(a.text(pageChild)).toContain("Offline words.");
    expect(a.text(pageChild)).toContain("Online words.");
    expect(b.text(pageChild)).toBe(a.text(pageChild));
  });

  it("delivers long offline edits in one reconnect, past the size of an ordinary message", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    b.connect();
    await room.drain();
    b.socket?.close(1006);
    await room.drain();
    // A page of 2,000 wide characters rewritten twelve times offline: the
    // history (kept, gc off) is ~70 KB as UTF-8, the page ends at the cap.
    const long = "字".repeat(2000);
    for (let i = 0; i < 12; i++) {
      const paragraph = b.doc.getXmlFragment(`page:${pageChild}`).get(0);
      const text = paragraph instanceof Y.XmlElement ? paragraph.get(0) : null;
      if (text instanceof Y.XmlText) text.delete(0, text.length);
      b.type(pageChild, long);
    }
    const reply = Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc));
    expect(reply.length).toBeGreaterThan(64 * 1024);
    b.retries.shift()?.();
    await room.drain();
    expect(b.socket?.server.closedWith).toBeNull();
    expect(a.text(pageChild)).toBe(long);
  });

  it("merges offline edits that added and then deleted a paragraph (the client keeps that history)", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    b.connect();
    await room.drain();
    b.socket?.close(1006);
    await room.drain();
    const fragment = b.doc.getXmlFragment(`page:${pageChild}`);
    const scrap = new Y.XmlElement("paragraph");
    fragment.insert(0, [scrap]);
    scrap.insert(0, [new Y.XmlText("scrapped idea")]);
    fragment.delete(0, 1);
    b.type(pageChild, "Kept words");
    b.retries.shift()?.();
    await room.drain();
    expect(b.socket?.server.closedWith).toBeNull();
    expect(b.states.at(-1)?.notice).toBeNull();
    expect(a.text(pageChild)).toBe("Kept words");
  });

  it("the client refuses a garbage-collecting doc", () => {
    expect(() => new BookRoomClient({ url: "wss://app.example.test/x", doc: new Y.Doc() })).toThrow(/gc: false/);
  });

  it("the client stops after repeated refused upgrades (no endless retries), and retry() starts again", () => {
    const retries: (() => void)[] = [];
    let opened = 0;
    const sockets: { onclose: ((e: { code: number }) => void) | null; onopen: ((e: unknown) => void) | null }[] = [];
    const client = new BookRoomClient({
      url: "wss://app.example.test/x",
      doc: new Y.Doc({ gc: false }),
      maxAttempts: 3,
      createSocket: () => {
        opened++;
        const socket = { binaryType: "", readyState: 0, send: () => undefined, close: () => undefined, onopen: null, onmessage: null, onclose: null, onerror: null };
        sockets.push(socket);
        return socket;
      },
      setTimer: (fn, ms) => {
        if (ms !== 30_000) retries.push(fn);
        return retries.length;
      },
      clearTimer: () => undefined,
    });
    client.connect();
    // A refused upgrade (a bare 404 or 401) reaches the browser as 1006, before any open.
    for (let i = 0; i < 4; i++) {
      sockets.at(-1)?.onclose?.({ code: 1006 });
      retries.shift()?.();
    }
    expect(opened).toBe(4);
    expect(client.state.status).toBe("unavailable");
    expect(retries).toHaveLength(0);
    client.retry();
    expect(opened).toBe(5);
    expect(client.state.status).toBe("connecting");
    // An open resets the count: later drops reconnect as before.
    sockets.at(-1)?.onopen?.({});
    sockets.at(-1)?.onclose?.({ code: 1006 });
    expect(client.state.status).toBe("connecting");
    expect(retries).toHaveLength(1);
  });

  it("keeps every change through a flush, a hibernation and a reload from storage", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Saved words");
    await room.drain();
    await room.runTimers(); // the flush
    room.hibernate();
    const reader = room.device(parentTicket("parent-a", "session-other"), accessFor([pageChild, pageParent]));
    reader.connect();
    await room.drain();
    expect(reader.text(pageParent)).toBe("Saved words");
  });

  it("writes a burst of typing as one row, and folds rows into the state now and then", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    for (const letter of "abcdefghij") a.type(pageParent, letter);
    await room.drain();
    await room.runTimers();
    expect(room.store.updateCount()).toBe(1);
    for (let i = 0; i < 60; i++) {
      a.type(pageParent, "x");
      await room.drain();
      await room.runTimers();
    }
    expect(room.store.updateCount()).toBeLessThan(51);
  });
});

describe("who may change what", () => {
  it("a person who may only watch gets every change but can't send one", async () => {
    const room = new TestRoom();
    const writer = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    const sibling = room.device(childTicket("sibling-a"), accessFor([]));
    writer.connect();
    sibling.connect();
    await room.drain();
    expect(sibling.client.state.canEdit).toBe(false);

    writer.type(pageChild, "Shared");
    await room.drain();
    expect(sibling.text(pageChild)).toBe("Shared");

    // A misbehaving client sends a change anyway: refused, nobody gets it.
    const rogue = new Y.Doc();
    Y.applyUpdate(rogue, Y.encodeStateAsUpdate(sibling.doc));
    rogue.getXmlFragment(`page:${pageChild}`).insert(0, [new Y.XmlElement("paragraph")]);
    sibling.socket?.send(encodeSync({ kind: "update", update: Y.encodeStateAsUpdate(rogue, Y.encodeStateVector(sibling.doc)) }));
    await room.drain();
    expect(sibling.states.at(-1)?.notice).toBe("read_only");
    expect(writer.doc.getXmlFragment(`page:${pageChild}`).length).toBe(1);
  });

  it("someone who may only watch can't send a deletion aimed at changes still on their way (it would erase them later)", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageChild]: "Mine" }));
    const sibling = room.device(childTicket("sibling-a"), accessFor([], { [pageChild]: "Mine" }));
    child.connect();
    sibling.connect();
    await room.drain();
    // The sibling learns the child's next words out of band and deletes them before they arrive.
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(child.doc));
    child.type(pageChild, " and more");
    Y.applyUpdate(scratch, Y.encodeStateAsUpdate(child.doc));
    const sv = Y.encodeStateVector(scratch);
    ((scratch.getXmlFragment(`page:${pageChild}`).get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(4, 9);
    sibling.socket?.send(encodeSync({ kind: "update", update: Y.encodeStateAsUpdate(scratch, sv) }));
    await room.drain();
    expect(sibling.states.at(-1)?.notice).toBe("read_only");
    expect(child.text(pageChild)).toBe("Mine and more");
    await room.runTimers(); // the flush (a pending flush keeps the object in memory)
    room.hibernate();
    const reader = room.device(parentTicket("parent-a", "s-reader"), accessFor([pageChild, pageParent], { [pageChild]: "Mine" }));
    reader.connect();
    await room.drain();
    expect(reader.text(pageChild)).toBe("Mine and more");
  });

  it("an invited co-author may change their own page but not the child's", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent]));
    const coAuthor = room.device(parentTicket("parent-b"), accessFor([pageParent]));
    child.connect();
    coAuthor.connect();
    await room.drain();
    expect(coAuthor.client.state.editablePageIds).toEqual([pageParent]);

    coAuthor.type(pageParent, "Grown-up page");
    await room.drain();
    expect(child.text(pageParent)).toBe("Grown-up page");

    coAuthor.type(pageChild, "Not mine");
    await room.drain();
    expect(child.text(pageChild)).toBe("");
    expect(coAuthor.states.at(-1)?.notice).toBe("refused");
  });

  it("refuses a co-author's GC-only update over a child's unused clocks; the child's next real edit still lands", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageChild]: "Mine" }));
    const coAuthor = room.device(parentTicket("parent-b"), accessFor([pageParent], { [pageChild]: "Mine" }));
    child.connect();
    coAuthor.connect();
    await room.drain();
    child.type(pageChild, " first");
    await room.drain();
    // Claim the child's next clocks as garbage-collected.
    const next = Y.getState(child.doc.store, child.doc.clientID);
    coAuthor.socket?.send(encodeSync({ kind: "update", update: gcUpdate(child.doc.clientID, next, 50) }));
    await room.drain();
    expect(coAuthor.states.at(-1)?.notice).toBe("refused");
    expect(coAuthor.client.state.status).toBe("out_of_step");
    child.type(pageChild, " and more");
    await room.drain();
    expect(child.socket?.server.closedWith).toBeNull();
    await room.runTimers();
    room.hibernate();
    const reader = room.device(parentTicket("parent-a", "s-reader"), accessFor([pageChild, pageParent], { [pageChild]: "Mine" }));
    reader.connect();
    await room.drain();
    expect(reader.text(pageChild)).toBe("Mine first and more");
  });

  it("an offline edit inside a paragraph another device deleted lands nowhere; the same update's other edits still arrive", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent], { [pageChild]: "Old paragraph" }));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageChild]: "Old paragraph" }));
    a.connect();
    b.connect();
    await room.drain();
    b.socket?.close(1006);
    await room.drain();
    // A deletes the paragraph (the room garbage-collects it)...
    a.doc.getXmlFragment(`page:${pageChild}`).delete(0, 1);
    await room.drain();
    await room.runTimers();
    // ...while B, offline, types inside it and writes on the other page.
    b.type(pageChild, " plus offline words");
    b.type(pageParent, "Other page words");
    b.retries.shift()?.();
    await room.drain();
    expect(b.socket?.server.closedWith).toBeNull();
    expect(b.states.at(-1)?.notice).toBeNull();
    expect(a.text(pageParent)).toBe("Other page words");
    expect(a.text(pageChild)).toBe("");
    await room.runTimers(); // the flush
    room.hibernate();
    const reader = room.device(parentTicket("parent-a", "s-reader"), accessFor([pageChild, pageParent], { [pageChild]: "Old paragraph" }));
    reader.connect();
    await room.drain();
    expect(reader.text(pageChild)).toBe("");
    expect(reader.text(pageParent)).toBe("Other page words");
  });

  it("a crafted item next to a collected one places nothing visible, and can't spend another person's clocks", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageChild]: "Gone soon" }));
    const coAuthor = room.device(parentTicket("parent-b"), accessFor([pageParent], { [pageChild]: "Gone soon" }));
    child.connect();
    coAuthor.connect();
    await room.drain();
    // The child writes (their client is now theirs and visible to others)...
    child.type(pageChild, " today");
    await room.drain();
    // ...the co-author notes a struct of the child's page, then the child deletes it (collected in the room).
    const text = (coAuthor.doc.getXmlFragment(`page:${pageChild}`).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const collectedId = (text as unknown as { _start: Y.Item })._start.id;
    child.doc.getXmlFragment(`page:${pageChild}`).delete(0, 1);
    await room.drain();
    // 1. Under the co-author's own client: new text whose origin is the collected struct.
    const own = forgeBeside(987_654, 0, collectedId, "hidden words");
    coAuthor.socket?.send(encodeSync({ kind: "update", update: own }));
    await room.drain();
    expect(child.text(pageChild)).toBe("");
    expect(JSON.stringify(child.doc.toJSON())).not.toContain("hidden words");
    // 2. The same under the child's client: refused, and the child's next real edit still lands.
    const childClient = child.doc.clientID;
    const stolen = forgeBeside(childClient, Y.getState(child.doc.store, childClient), collectedId, "x".repeat(40));
    coAuthor.socket?.send(encodeSync({ kind: "update", update: stolen }));
    await room.drain();
    expect(coAuthor.states.at(-1)?.notice).toBe("refused");
    const watcher = room.device(parentTicket("parent-a", "s-watch"), accessFor([]));
    watcher.connect();
    await room.drain();
    child.doc.getXmlFragment(`page:${pageChild}`).insert(0, [new Y.XmlElement("paragraph")]);
    child.type(pageChild, "Fresh words");
    await room.drain();
    expect(watcher.text(pageChild)).toBe("Fresh words");
  });

  it("refuses new structs under a Yjs client another person writes with, even on a page the sender may edit", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent]));
    const coAuthor = room.device(parentTicket("parent-b"), accessFor([pageParent]));
    child.connect();
    coAuthor.connect();
    await room.drain();
    child.type(pageParent, "Child here");
    await room.drain();
    // The co-author forges an item under the child's client, on the co-author's own page.
    const forger = new Y.Doc({ gc: false });
    Y.applyUpdate(forger, Y.encodeStateAsUpdate(child.doc));
    // Set after syncing: Yjs picks a new ID when a remote update carries its own.
    forger.clientID = child.doc.clientID;
    const sv = Y.encodeStateVector(forger);
    forger.getXmlFragment(`page:${pageParent}`).insert(0, [new Y.XmlElement("paragraph")]);
    coAuthor.socket?.send(encodeSync({ kind: "update", update: Y.encodeStateAsUpdate(forger, sv) }));
    await room.drain();
    expect(coAuthor.states.at(-1)?.notice).toBe("refused");
    const watcher = room.device(parentTicket("parent-a", "s-watch"), accessFor([]));
    watcher.connect();
    await room.drain();
    child.type(pageParent, " and more");
    await room.drain();
    expect(watcher.text(pageParent)).toBe("Child here and more");
  });

  it("a refused change stops the client (out of step), and a fresh document rejoins and saves the next edits", async () => {
    const room = new TestRoom();
    const child = room.device(childTicket(), accessFor([pageChild, pageParent]));
    const parentAccess = accessFor([pageChild, pageParent]);
    const grownUp = room.device(parentTicket("parent-b"), parentAccess);
    child.connect();
    grownUp.connect();
    await room.drain();
    grownUp.socket?.close(1006);
    await room.drain();
    // Offline, the grown-up writes on both pages; meanwhile the child's page is credited to the child alone.
    grownUp.type(pageChild, "Not mine any more");
    grownUp.type(pageParent, "My page");
    room.checks.set(grownUp.ticket.sessionId, () => accessFor([pageParent]));
    grownUp.retries.shift()?.();
    await room.drain();
    // The whole reconnect is refused: told why, and closed, instead of typing on unsaved.
    expect(grownUp.states.at(-1)?.notice).toBe("refused");
    expect(grownUp.socket?.server.closedWith).toBe(4409);
    expect(grownUp.client.state.status).toBe("out_of_step");
    expect(grownUp.retries).toHaveLength(0);
    expect(child.text(pageChild)).toBe("");
    // What useBookRoom does next: a fresh document, which syncs and saves.
    const fresh = room.device(grownUp.ticket, accessFor([pageParent]));
    fresh.connect();
    await room.drain();
    fresh.type(pageParent, "My page again");
    await room.drain();
    expect(fresh.socket?.server.closedWith).toBeNull();
    expect(child.text(pageParent)).toBe("My page again");
  });

  it("refuses a change that would take a page past what D1 keeps (2,000 characters), so nothing is left unsaved", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a"), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    b.connect();
    await room.drain();
    a.type(pageChild, "x".repeat(maxPageTextLength - 1));
    await room.drain();
    expect(b.text(pageChild)).toHaveLength(maxPageTextLength - 1);
    // Exactly at the cap is fine; one more character is refused.
    a.type(pageChild, "y");
    await room.drain();
    expect(b.text(pageChild)).toHaveLength(maxPageTextLength);
    a.type(pageChild, "z");
    await room.drain();
    expect(a.states.at(-1)?.notice).toBe("page_too_long");
    expect(a.client.state.status).toBe("out_of_step");
    expect(b.text(pageChild)).toHaveLength(maxPageTextLength);
    // Shrinking a page is always allowed, even near the cap.
    const text = (b.doc.getXmlFragment(`page:${pageChild}`).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    text.delete(0, 10);
    await room.drain();
    expect(b.socket?.server.closedWith).toBeNull();
    await room.runTimers();
    room.hibernate();
    const reader = room.device(parentTicket("parent-a", "s-reader"), accessFor([pageChild, pageParent]));
    reader.connect();
    await room.drain();
    expect(reader.text(pageChild)).toHaveLength(maxPageTextLength - 10);
  });

  it("refuses a change to a root that isn't a page of the book (no hidden channel)", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    const b = room.device(parentTicket("parent-a", "session-b"), accessFor([pageChild, pageParent]));
    a.connect();
    b.connect();
    await room.drain();
    a.doc.getMap("notes").set("hello", "synthetic");
    a.doc.getXmlFragment("page:not-a-page-of-this-book").insert(0, [new Y.XmlElement("paragraph")]);
    await room.drain();
    expect(b.doc.share.has("notes")).toBe(false);
    expect(b.doc.share.has("page:not-a-page-of-this-book")).toBe(false);
  });
});

describe("control messages and limits", () => {
  it("presence: only a page of the book, shared as person IDs", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild]));
    a.connect();
    b.connect();
    await room.drain();
    b.client.setPage(pageChild);
    await room.drain();
    expect(a.client.state.people).toEqual(
      expect.arrayContaining([
        { person: { kind: "child", id: "child-a" }, pageId: pageChild },
        { person: { kind: "parent", id: "parent-a" }, pageId: null },
      ]),
    );
    // Free text dressed as a page ID: the socket is closed.
    b.client.setPage("meet-me-at-the-park");
    await room.drain();
    expect(b.socket?.server.closedWith).toBe(4400);
  });

  it("presence is kept with the socket only (SS-122): nothing about it is stored, and it goes when the person leaves", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    const b = room.device(childTicket(), accessFor([pageChild]));
    a.connect();
    b.connect();
    await room.drain();
    const stored = () => {
      const tables = room.sql.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all() as { name: string }[];
      return Object.fromEntries(tables.map(({ name }) => [name, room.sql.db.prepare(`SELECT * FROM "${name}"`).all()]));
    };
    const before = stored();
    b.client.setPage(pageChild);
    a.client.setPage(pageParent);
    await room.drain();
    await room.runTimers();
    expect(a.client.state.people).toEqual(
      expect.arrayContaining([
        { person: { kind: "child", id: "child-a" }, pageId: pageChild },
        { person: { kind: "parent", id: "parent-a" }, pageId: pageParent },
      ]),
    );
    expect(stored()).toEqual(before);

    b.client.destroy();
    await room.drain();
    expect(a.client.state.people).toEqual([{ person: { kind: "parent", id: "parent-a" }, pageId: pageParent }]);
  });

  it("closes a socket that sends JSON it doesn't know, or anything that isn't a sync message", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild]));
    a.connect();
    await room.drain();
    a.socket?.send(JSON.stringify({ type: "chat", text: "synthetic" }));
    await room.drain();
    expect(a.socket?.server.closedWith).toBe(4400);

    const b = room.device(parentTicket("parent-a", "session-awareness"), accessFor([pageChild]));
    b.connect();
    await room.drain();
    b.socket?.send(new Uint8Array([1, 0])); // an awareness message
    await room.drain();
    expect(b.socket?.server.closedWith).toBe(4400);
  });

  it("closes a socket that sends a message over the size cap, or too many messages", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild]));
    a.connect();
    await room.drain();
    a.socket?.send(new Uint8Array(maxSyncBytes + 1));
    await room.drain();
    expect(a.socket?.server.closedWith).toBe(4413);

    const c = room.device(parentTicket("parent-a", "session-text"), accessFor([pageChild]));
    c.connect();
    await room.drain();
    c.socket?.send(JSON.stringify({ type: "presence", pageId: null, pad: "x".repeat(maxControlBytes) }));
    await room.drain();
    expect(c.socket?.server.closedWith).toBe(4413);

    const d = room.device(parentTicket("parent-a", "session-bytes"), accessFor([pageChild]));
    d.connect();
    await room.drain();
    // Well-formed sync frames full of junk: each is refused (no close), until the byte budget runs out.
    const junk = encodeSync({ kind: "update", update: new Uint8Array(maxSyncBytes - 16) });
    for (let i = 0; i * junk.length <= maxBytesPerWindow; i++) d.socket?.send(junk);
    await room.drain();
    expect(d.socket?.server.closedWith).toBe(4429);

    const b = room.device(parentTicket("parent-a", "session-flood"), accessFor([pageChild]));
    b.connect();
    await room.drain();
    for (let i = 0; i <= maxMessagesPerWindow; i++) b.socket?.send(JSON.stringify({ type: "presence", pageId: null }));
    await room.drain();
    expect(b.socket?.server.closedWith).toBe(4429);
  });
});

describe("re-checking access while connected", () => {
  it("closes the sockets whose session ended or whose access was revoked, and keeps the rest", async () => {
    const room = new TestRoom();
    const stays = room.device(parentTicket("parent-a", "s-stays"), accessFor([pageChild, pageParent]));
    const signedOut = room.device(parentTicket("parent-a", "s-out"), accessFor([pageChild]));
    const held = room.device(childTicket(), accessFor([pageChild]));
    const gone = room.device(parentTicket("parent-a", "s-gone"), accessFor([pageChild]));
    const broken = room.device(parentTicket("parent-a", "s-broken"), accessFor([pageChild]));
    for (const d of [stays, signedOut, held, gone, broken]) d.connect();
    await room.drain();
    expect(room.alarm).toBe(room.clock.now() + recheckIntervalMs);

    room.checks.set("s-out", () => {
      throw errorNamed("BookRoomSessionEndedError");
    });
    room.checks.set(held.ticket.sessionId, () => {
      throw errorNamed("AccessDeniedError", "legal_hold");
    });
    room.checks.set("s-gone", () => {
      throw errorNamed("AccessDeniedError", "not_found");
    });
    room.checks.set("s-broken", () => {
      throw new TypeError("d1 unavailable");
    });
    room.clock.t += recheckIntervalMs;
    await room.core.alarm();
    await room.drain();
    expect(signedOut.socket?.server.closedWith).toBe(4401);
    expect(held.socket?.server.closedWith).toBe(4403);
    expect(gone.socket?.server.closedWith).toBe(4410);
    expect(broken.socket?.server.closedWith).toBe(1011);
    expect(stays.socket?.server.closedWith).toBeNull();
    expect(room.alarm).toBe(room.clock.now() + recheckIntervalMs);
    expect(JSON.stringify(room.logs)).not.toContain("synthetic");
  });

  it("updates what a person may change when it changes (a co-author's invitation narrowed)", async () => {
    const room = new TestRoom();
    const coAuthor = room.device(parentTicket("parent-b"), accessFor([pageChild, pageParent]));
    coAuthor.connect();
    await room.drain();
    room.checks.set(coAuthor.ticket.sessionId, () => accessFor([pageParent]));
    await room.core.alarm();
    await room.drain();
    expect(coAuthor.client.state.editablePageIds).toEqual([pageParent]);
  });

  it("a new device joining never postpones the re-check of the sockets already open", async () => {
    const room = new TestRoom();
    const first = room.device(parentTicket("parent-a", "s-first"), accessFor([pageChild]));
    first.connect();
    await room.drain();
    const deadline = room.alarm;
    expect(deadline).toBe(room.clock.now() + recheckIntervalMs);
    for (let i = 0; i < 5; i++) {
      room.clock.t += 20_000;
      room.device(parentTicket("parent-a", `s-join-${i}`), accessFor([pageChild])).connect();
      await room.drain();
      expect(room.alarm).toBe(deadline);
    }
  });

  it("keeps the re-check of a device that joins while the last one out is still saving to D1", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket("parent-a", "s-a"), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Pending words");
    await room.drain();
    let release: () => void = () => undefined;
    room.writeBackGate = new Promise<void>((r) => {
      release = r;
    });
    a.socket?.close(); // the last one out: flush, snapshot, write-back (held)
    const closing = room.queue.shift();
    const closed = closing?.();
    await new Promise((r) => setTimeout(r, 0));
    // A device joins while D1 is still saving.
    room.clock.t += 5_000;
    const b = room.device(parentTicket("parent-a", "s-b"), accessFor([pageChild, pageParent], { [pageParent]: "Pending words" }));
    b.connect();
    await room.drain();
    const deadline = room.alarm;
    expect(deadline).not.toBeNull();
    expect(deadline ?? Infinity).toBeLessThanOrEqual(room.clock.now() + recheckIntervalMs);
    release();
    await closed;
    // The save finished: the joined device's re-check is still due within the minute.
    expect(room.alarm).toBe(deadline);
  });

  it("stops the alarm once nobody is connected", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild]));
    a.connect();
    await room.drain();
    a.socket?.close();
    await room.drain();
    expect(room.alarm).toBeNull();
  });
});

describe("snapshots and the write-back to D1", () => {
  it("takes a snapshot when the last person leaves and writes changed pages back as the person who changed them", async () => {
    const room = new TestRoom();
    const kid = room.device(childTicket(), accessFor([pageChild, pageParent], { [pageChild]: "Start" }));
    kid.connect();
    await room.drain();
    kid.type(pageChild, " and more");
    await room.drain();
    kid.socket?.close();
    await room.drain();
    expect(room.store.listSnapshots()).toHaveLength(1);
    expect(room.writeBacks).toEqual([{ ticket: childTicket(), pageId: pageChild, text: "Start and more" }]);
  });

  it("retries a failed write-back without a new change: on the next alarm while connected, then while idle a few times", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Must reach D1");
    await room.drain();
    room.failWriteBacks = true;
    room.clock.t += snapshotIntervalMs;
    await room.core.alarm();
    expect(room.writeBacks).toEqual([]);
    // D1 is back; nothing changed in the document since.
    room.failWriteBacks = false;
    room.clock.t += recheckIntervalMs;
    await room.core.alarm();
    expect(room.writeBacks.map((w) => w.text)).toEqual(["Must reach D1"]);

    // The last person leaves while D1 is down: the room keeps an alarm to retry, then gives up waiting for the next connection.
    a.type(pageParent, " again");
    await room.drain();
    room.failWriteBacks = true;
    a.socket?.close();
    await room.drain();
    expect(room.alarm).toBe(room.clock.now() + snapshotIntervalMs);
    room.failWriteBacks = false;
    room.clock.t += snapshotIntervalMs;
    await room.core.alarm();
    expect(room.writeBacks.map((w) => w.text)).toEqual(["Must reach D1", "Must reach D1 again"]);
    expect(room.alarm).toBeNull();
  });

  it("keeps a page pending when it changes while its write-back is in flight", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "First");
    await room.drain();
    let release: () => void = () => undefined;
    room.writeBackGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    room.clock.t += snapshotIntervalMs;
    const snapshot = room.core.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    // Meanwhile: another change, flushed.
    a.type(pageParent, " second");
    await room.drain();
    await room.runTimers();
    release();
    room.writeBackGate = null;
    await snapshot;
    expect(room.writeBacks.map((w) => w.text)).toEqual(["First"]);
    // D1 now holds what the first write-back wrote.
    room.checks.set(a.ticket.sessionId, () => accessFor([pageChild, pageParent], { [pageParent]: "First" }));
    room.clock.t += recheckIntervalMs;
    await room.core.alarm();
    expect(room.writeBacks.map((w) => w.text)).toEqual(["First", "First second"]);
  });

  it("runs write-backs one at a time, so an older save never lands after a newer one", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "First");
    await room.drain();
    let release: () => void = () => undefined;
    room.writeBackGate = new Promise<void>((r) => {
      release = r;
    });
    room.clock.t += snapshotIntervalMs;
    const older = room.core.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    a.type(pageParent, " second");
    await room.drain();
    await room.runTimers();
    room.clock.t += snapshotIntervalMs;
    const newer = room.core.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    // The newer save waits for the older one instead of overtaking it.
    expect(room.writeBacks).toEqual([]);
    release();
    room.writeBackGate = null;
    await Promise.all([older, newer]);
    expect(room.writeBacks.map((w) => w.text)).toEqual(["First", "First second"]);
    expect(room.store.pageSync().find((r) => r.pageId === pageParent)).toMatchObject({ written: "First second", editor: null });
  });

  it("an access check that read D1 before a write-back finished can't roll the room back to the older words", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Room words");
    await room.drain();
    let releaseWrite: () => void = () => undefined;
    let releaseCheck: () => void = () => undefined;
    room.writeBackGate = new Promise<void>((r) => {
      releaseWrite = r;
    });
    room.checkGate = new Promise<void>((r) => {
      releaseCheck = r;
    });
    room.clock.t += snapshotIntervalMs;
    const snapshot = room.core.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    // The alarm's check reads D1 now (still the old, empty page)...
    const alarm = room.core.alarm();
    await new Promise((r) => setTimeout(r, 0));
    // ...the write-back lands, then the check answers with its stale read.
    releaseWrite();
    room.writeBackGate = null;
    await snapshot;
    releaseCheck();
    room.checkGate = null;
    await alarm;
    await room.drain();
    expect(room.writeBacks.map((w) => w.text)).toEqual(["Room words"]);
    expect(a.text(pageParent)).toBe("Room words");
  });

  it("a page read taken while a write-back is in flight isn't fresh, even if D1 already holds the save", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Saved");
    await room.drain();
    let releaseWrite: () => void = () => undefined;
    room.writeBackGate = new Promise<void>((r) => {
      releaseWrite = r;
    });
    room.clock.t += snapshotIntervalMs;
    const snapshot = room.core.snapshot();
    await new Promise((r) => setTimeout(r, 0));
    // More typing while D1 is writing...
    a.type(pageParent, " and more");
    await room.drain();
    // ...and a check that starts and ends inside the write-back, reading D1 after it committed.
    room.checks.set(a.ticket.sessionId, () => accessFor([pageChild, pageParent], { [pageParent]: "Saved" }));
    const alarm = room.core.alarm();
    await new Promise((r) => setTimeout(r, 0)); // the check has answered and reconciled
    releaseWrite();
    await snapshot;
    await alarm;
    await room.drain();
    expect(a.text(pageParent)).toBe("Saved and more");
  });

  it("stops retrying a write-back while idle after the limit, until someone connects", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "Stuck");
    await room.drain();
    room.failWriteBacks = true;
    a.socket?.close();
    await room.drain();
    let alarms = 0;
    while (room.alarm !== null && alarms < 20) {
      room.clock.t = room.alarm;
      await room.core.alarm();
      alarms++;
    }
    expect(alarms).toBe(maxWriteBackRetries);
    expect(room.logs.some((l) => l.event === "room.writeback_waiting")).toBe(true);
  });

  it("takes a snapshot at most every interval while people edit", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageParent, "one");
    await room.drain();
    room.clock.t += recheckIntervalMs;
    await room.core.alarm();
    expect(room.store.listSnapshots()).toHaveLength(1); // the first change: none taken before
    a.type(pageParent, " two");
    await room.drain();
    room.clock.t += recheckIntervalMs;
    await room.core.alarm();
    expect(room.store.listSnapshots()).toHaveLength(1);
    room.clock.t += snapshotIntervalMs;
    await room.core.alarm();
    expect(room.store.listSnapshots()).toHaveLength(2);
  });

  it("keeps at most the retention schedule's number of snapshots, dropping the oldest", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    for (let i = 0; i < maxSnapshots + 5; i++) {
      a.type(pageParent, String(i % 10));
      await room.drain();
      room.clock.t += snapshotIntervalMs;
      await room.core.snapshot();
    }
    const kept = room.store.listSnapshots();
    expect(kept).toHaveLength(maxSnapshots);
    expect(kept[0]?.id).toBe(6);
    const oldest = room.store.readSnapshot(kept[0]?.id ?? 0);
    expect(oldest?.getXmlFragment(`page:${pageParent}`).length).toBe(1);
  });

  it("takes D1's words when a page changed outside the room, and seeds new pages", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent], { [pageChild]: "First" }));
    a.connect();
    await room.drain();
    room.checks.set(a.ticket.sessionId, () => accessFor([pageChild, pageParent], { [pageChild]: "Changed in D1" }));
    await room.core.alarm();
    await room.drain();
    expect(a.text(pageChild)).toBe("Changed in D1");
  });
});

describe("deletion (the nightly wipe)", () => {
  it("wipe: closes every socket and deletes everything the room stores", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild]));
    a.connect();
    await room.drain();
    a.type(pageChild, "Words to delete");
    await room.drain();
    await room.core.wipe();
    await room.drain();
    expect(a.socket?.server.closedWith).toBe(4410);
    expect(a.client.state.status).toBe("ended");
    expect(room.wiped).toBe(1);
    expect(room.sql.db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`).all()).toEqual([]);
  });

  it("removePages: the deleted page's words leave the document, the stored state and every snapshot", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild, pageParent]));
    a.connect();
    await room.drain();
    a.type(pageChild, "Secret synthetic sentence");
    a.type(pageParent, "Kept words");
    await room.drain();
    await room.core.snapshot();
    a.socket?.close();
    await room.drain();
    expect(room.store.listSnapshots().length).toBeGreaterThan(0);

    room.hibernate();
    await room.core.removePages([pageChild]);
    expect(room.store.listSnapshots()).toEqual([]);
    const stored = Buffer.concat(room.store.loadDocument().map((u) => Buffer.from(u)));
    expect(stored.includes("Secret synthetic sentence")).toBe(false);
    expect(stored.includes("Kept words")).toBe(true);
    const reloaded = new Y.Doc();
    for (const u of room.store.loadDocument()) Y.applyUpdate(reloaded, u);
    expect(reloaded.getXmlFragment(`page:${pageChild}`).length).toBe(0);
  });

  it("removePages on a room that never stored anything writes nothing", async () => {
    const room = new TestRoom();
    await room.core.removePages([pageChild]);
    expect(room.store.loadDocument()).toEqual([]);
    expect(room.store.getMeta("book_id")).toBeNull();
  });

  it("refuses a socket for another book than the one the room holds", async () => {
    const room = new TestRoom();
    const a = room.device(parentTicket(), accessFor([pageChild]));
    a.connect();
    await room.drain();
    room.store.setMeta("book_id", `${bookId}-other`);
    const b = room.device(parentTicket("parent-a", "s-b"), accessFor([pageChild]));
    b.connect();
    await room.drain();
    expect(b.socket?.server.closedWith).toBe(4403);
  });
});
