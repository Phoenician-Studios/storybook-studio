import * as Y from "yjs";
import { pageIdOfRoot, pageRootName } from "./protocol";

// The book's Yjs document (SS-121) and the checks on every change sent to it.
//
// Shape: one root Y.XmlFragment per page, named `page:<page id>`, holding
// the page's words as TipTap writes them (paragraph elements with text in
// them), so the editor binds each page with TipTap Collaboration's `field`.
// The document holds words only. Drawings stay assets on the page in D1.
//
// Before the room applies a change, it works out which pages the change
// touches (`touchedPages`): every new item's root, through its parent or the
// item it was typed next to, and every deleted item's root. A change is
// refused when it touches a root that isn't a page of the book the sender may
// edit, or carries content an editor never sends (subdocuments, binary or
// JSON blobs). So nobody can add a hidden root to pass messages around, a
// co-author can't change a child's page, and someone who may only watch can't
// change anything.

type Struct = Y.Item | Y.GC;

/** Where an item sits: the page root's name, and what kind of node holds it. */
interface Place {
  readonly root: string;
  readonly holder: "root" | "paragraph" | "text";
}

/**
 * The editor's schema today (apps/web: Document, Paragraph, Text): a page
 * root holds paragraphs, a paragraph holds text, text holds characters. No
 * attributes, marks or raw values, so nothing can ride along unseen. Widen
 * this with the editor's schema, in review.
 */
export const paragraphNodeName = "paragraph";

/** The root type a type lives under, and that root's name in the document. */
function rootName(type: Y.AbstractType<unknown>): string | null {
  let current = type;
  for (let depth = 0; current._item !== null; depth++) {
    if (depth > 1000) return null;
    const parent = current._item.parent;
    if (!(parent instanceof Y.AbstractType)) return null;
    current = parent;
  }
  try {
    return Y.findRootTypeKey(current);
  } catch {
    return null;
  }
}

/** What kind of node a type is, as a holder of items. */
function holderOf(type: Y.AbstractType<unknown>): Place["holder"] | null {
  if (type._item === null) return "root";
  if (type instanceof Y.XmlText) return "text";
  if (type instanceof Y.XmlElement && type.nodeName === paragraphNodeName) return "paragraph";
  return null;
}

function placeOfType(type: Y.AbstractType<unknown>): Place | null {
  const root = rootName(type);
  const holder = holderOf(type);
  return root === null || holder === null ? null : { root, holder };
}

/** An item Yjs will integrate as garbage (next to, or inside, something the room collected). */
const nowhere = "nowhere" as const;
type Placement = Place | typeof nowhere | null;

function findIn(structs: readonly Struct[] | undefined, clock: number): Struct | undefined {
  if (structs === undefined) return undefined;
  let lo = 0;
  let hi = structs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = structs[mid];
    if (s === undefined) return undefined;
    if (clock < s.id.clock) hi = mid - 1;
    else if (clock >= s.id.clock + s.length) lo = mid + 1;
    else return s;
  }
  return undefined;
}

function docStruct(doc: Y.Doc, id: Y.ID): Struct | undefined {
  const structs = doc.store.clients.get(id.client) as Struct[] | undefined;
  return findIn(structs, id.clock);
}

/** Whether an item's content may sit in this holder. */
function fits(item: Y.Item, holder: Place["holder"]): boolean {
  const content = item.content;
  if (content instanceof Y.ContentDeleted) return true;
  if (content instanceof Y.ContentString) return holder === "text";
  if (content instanceof Y.ContentType) {
    if (holder === "root") return content.type instanceof Y.XmlElement && content.type.nodeName === paragraphNodeName;
    if (holder === "paragraph") return content.type instanceof Y.XmlText;
    return false;
  }
  return false;
}

/**
 * The pages a change touches, or null when it can't be placed or doesn't fit
 * the editor's schema (a root that isn't a page, an attribute, a raw value,
 * a subdocument, a reference the room can't resolve). Doesn't change the
 * document.
 */
export function touchedPages(doc: Y.Doc, update: Uint8Array): Set<string> | null {
  let decoded: ReturnType<typeof Y.decodeUpdate>;
  try {
    decoded = Y.decodeUpdate(update);
  } catch {
    return null;
  }
  const local = new Map<number, Struct[]>();
  for (const s of decoded.structs) {
    if (s instanceof Y.Skip) continue;
    const list = local.get(s.id.client) ?? [];
    list.push(s);
    local.set(s.id.client, list);
  }
  for (const list of local.values()) list.sort((a, b) => a.id.clock - b.id.clock);

  const memo = new Map<Y.Item, Placement>();

  /** Whether the room already has this ID. The room's own structs always win over the update's copies of them. */
  const inDoc = (id: Y.ID): boolean => id.clock < Y.getState(doc.store, id.client);

  /**
   * The place of an item the room already has: where it really is, not where
   * an update says it is. Next to something the room garbage-collected, Yjs
   * integrates the new item as garbage too (no parent), so it lands nowhere.
   */
  const placeOfDocItem = (id: Y.ID): Placement => {
    const known = docStruct(doc, id);
    if (known instanceof Y.GC) return nowhere;
    if (!(known instanceof Y.Item) || !(known.parent instanceof Y.AbstractType)) return null;
    return placeOfType(known.parent);
  };

  /** The place an item sits in (its parent), for an item of this update the room doesn't have in full. */
  const placeOfLocal = (item: Y.Item, depth: number): Placement => {
    if (depth > 1000) return null;
    const cached = memo.get(item);
    if (cached !== undefined) return cached;
    memo.set(item, null); // cycle guard
    let result: Placement = null;
    const parent: unknown = item.parent;
    // An item the room partly has lands, for the rest, where its own references
    // say (Yjs resolves the parent before it skips the known part), and those
    // references are resolved against the room's document first.
    if (item.parentSub !== null) result = null;
    else if (typeof parent === "string") result = { root: parent, holder: "root" };
    else if (parent instanceof Y.ID) result = placeInside(parent, depth + 1);
    else if (item.origin !== null) result = placeBeside(item.origin, depth + 1);
    else if (item.rightOrigin !== null) result = placeBeside(item.rightOrigin, depth + 1);
    memo.set(item, result);
    return result;
  };

  /** The place inside the type an item creates (a `parent` reference). */
  const placeInside = (id: Y.ID, depth: number): Placement => {
    if (inDoc(id)) {
      const known = docStruct(doc, id);
      // A parent the room garbage-collected: Yjs integrates the item as garbage.
      if (known instanceof Y.GC) return nowhere;
      if (!(known instanceof Y.Item) || !(known.content instanceof Y.ContentType)) return null;
      return placeOfType(known.content.type);
    }
    const mine = findIn(local.get(id.client), id.clock);
    if (!(mine instanceof Y.Item) || !(mine.content instanceof Y.ContentType)) return null;
    const outer = placeOfLocal(mine, depth);
    if (outer === null || outer === nowhere) return outer;
    const type = mine.content.type;
    const holder = type instanceof Y.XmlText ? "text" : type instanceof Y.XmlElement && type.nodeName === paragraphNodeName ? "paragraph" : null;
    return holder === null ? null : { root: outer.root, holder };
  };

  /** The place of the item an item was typed next to (an origin reference). */
  const placeBeside = (id: Y.ID, depth: number): Placement => {
    if (inDoc(id)) return placeOfDocItem(id);
    const mine = findIn(local.get(id.client), id.clock);
    return mine instanceof Y.Item ? placeOfLocal(mine, depth) : null;
  };

  /** An update's copy of a struct the room already has in full: Yjs skips it. */
  const alreadyIntegrated = (s: Struct): boolean => s.id.clock + s.length <= Y.getState(doc.store, s.id.client);

  const roots = new Set<string>();
  for (const s of decoded.structs) {
    if (s instanceof Y.Skip || alreadyIntegrated(s)) continue;
    // A new GC range places nothing, yet Yjs would take those clocks as
    // spent and drop the real edits that later arrive with them, on any
    // page. Only ranges the room already has may pass.
    if (s instanceof Y.GC) return null;
    const place = placeOfLocal(s, 0);
    if (place === nowhere) continue; // integrated as garbage: nothing visible, no page
    if (place === null || !fits(s, place.holder)) return null;
    roots.add(place.root);
  }

  for (const [client, ranges] of decoded.ds.clients) {
    // What the room can see of this client: the document's structs (0 up to
    // its state) and this update's own, where they continue from there. A
    // deletion reaching past that is refused: Yjs would keep it pending and
    // apply it to structs that arrive later, which nobody authorized it for.
    let known = Y.getState(doc.store, client);
    for (const s of local.get(client) ?? []) {
      if (s.id.clock <= known) known = Math.max(known, s.id.clock + s.length);
    }
    for (const { clock, len } of ranges) {
      if (clock + len > known) return null;
      for (const s of local.get(client) ?? []) {
        if (s.id.clock + s.length <= clock || s.id.clock >= clock + len || !(s instanceof Y.Item) || alreadyIntegrated(s)) continue;
        const place = placeOfLocal(s, 0);
        if (place === nowhere) continue;
        if (place === null) return null;
        roots.add(place.root);
      }
      for (const s of (doc.store.clients.get(client) as Struct[] | undefined) ?? []) {
        if (s.id.clock + s.length <= clock || s.id.clock >= clock + len || !(s instanceof Y.Item)) continue;
        // Already deleted in the room: a full state's delete set repeats it; nothing new happens there.
        if (s.deleted) continue;
        const root = s.parent instanceof Y.AbstractType ? rootName(s.parent) : null;
        if (root === null) return null;
        roots.add(root);
      }
    }
  }

  const pages = new Set<string>();
  for (const root of roots) {
    const id = pageIdOfRoot(root);
    if (id === null) return null;
    pages.add(id);
  }
  return pages;
}

/**
 * The Yjs clients an update writes new structs for (clocks the room doesn't
 * have yet). The room binds each client to the person who first writes with
 * it, so nobody can spend another person's clocks and have their next real
 * edits dropped as already known.
 */
export function writtenClients(doc: Y.Doc, update: Uint8Array): Set<number> {
  const clients = new Set<number>();
  try {
    for (const s of Y.decodeUpdate(update).structs) {
      if (s instanceof Y.Skip) continue;
      if (s.id.clock + s.length > Y.getState(doc.store, s.id.client)) clients.add(s.id.client);
    }
  } catch {
    // Unreadable: touchedPages refuses it.
  }
  return clients;
}

/** Whether an update carries nothing: no new structs and no deletions (a sync reply from someone with nothing new). */
export function isEmptyUpdate(update: Uint8Array): boolean {
  try {
    const decoded = Y.decodeUpdate(update);
    return decoded.structs.length === 0 && decoded.ds.clients.size === 0;
  } catch {
    return false;
  }
}

/** The pages (roots) a local transaction changed, for crediting the change to its sender. */
export function changedPages(doc: Y.Doc, transaction: Y.Transaction): string[] {
  const pages: string[] = [];
  for (const [name, type] of doc.share) {
    const id = pageIdOfRoot(name);
    if (id !== null && (transaction.changed.has(type) || transaction.changedParentTypes.has(type))) pages.push(id);
  }
  return pages;
}

export function pageFragment(doc: Y.Doc, pageId: string): Y.XmlFragment {
  return doc.getXmlFragment(pageRootName(pageId));
}

function deltaText(text: Y.XmlText): string {
  return (text.toDelta() as { insert?: unknown }[]).map((d) => (typeof d.insert === "string" ? d.insert : "")).join("");
}

function elementText(element: Y.XmlElement): string {
  return element
    .toArray()
    .map((child) => (child instanceof Y.XmlText ? deltaText(child) : child instanceof Y.XmlElement ? elementText(child) : ""))
    .join("");
}

/**
 * A page's words as plain text: one line per paragraph, characters as typed.
 * The same text the editor saves today (`plainText` in apps/web), so a
 * write-back to D1 and a save from the editor agree.
 */
export function pageText(doc: Y.Doc, pageId: string): string {
  return pageFragment(doc, pageId)
    .toArray()
    .map((node) => (node instanceof Y.XmlElement ? elementText(node) : node instanceof Y.XmlText ? deltaText(node) : ""))
    .join("\n");
}

/** Replace a page's content with these words, one paragraph per line (seeding from D1, or a change made outside the room). */
export function setPageText(doc: Y.Doc, pageId: string, text: string, origin: unknown): void {
  const fragment = pageFragment(doc, pageId);
  doc.transact(() => {
    if (fragment.length > 0) fragment.delete(0, fragment.length);
    const paragraphs = text.split("\n").map((line) => {
      const paragraph = new Y.XmlElement("paragraph");
      if (line !== "") paragraph.insert(0, [new Y.XmlText(line)]);
      return paragraph;
    });
    fragment.insert(0, paragraphs);
  }, origin);
}

/** Empty a page's content (the page was deleted in D1). */
export function clearPage(doc: Y.Doc, pageId: string, origin: unknown): void {
  const fragment = pageFragment(doc, pageId);
  if (fragment.length === 0) return;
  doc.transact(() => fragment.delete(0, fragment.length), origin);
}

/** The page IDs that have a root in the document. */
export function documentPageIds(doc: Y.Doc): string[] {
  const ids: string[] = [];
  for (const name of doc.share.keys()) {
    const id = pageIdOfRoot(name);
    if (id !== null) ids.push(id);
  }
  return ids;
}

/**
 * Whether applying this update would take a page past `max` characters (the
 * words D1 keeps for a page; the write-back can't save more). A page already
 * past it may still shrink. Cheap in the usual case: every new item adds at
 * most its length to the page's text (a paragraph adds one line break), so a
 * page that stays under `max` even with all of them can't overfill. Only near
 * the cap is the update tried on a copy of the document.
 */
export function overfillsPage(doc: Y.Doc, update: Uint8Array, touched: ReadonlySet<string>, max: number): boolean {
  let added = 0;
  for (const s of Y.decodeUpdate(update).structs) if (s instanceof Y.Item) added += s.length;
  const before = new Map([...touched].map((id) => [id, pageText(doc, id).length]));
  if ([...before.values()].every((length) => length + added <= max)) return false;
  const trial = new Y.Doc({ gc: false });
  try {
    Y.applyUpdate(trial, Y.encodeStateAsUpdate(doc));
    Y.applyUpdate(trial, update);
    return [...touched].some((id) => {
      const after = pageText(trial, id).length;
      return after > max && after > (before.get(id) ?? 0);
    });
  } finally {
    trial.destroy();
  }
}
