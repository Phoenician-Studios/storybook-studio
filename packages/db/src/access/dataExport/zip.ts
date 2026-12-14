// A minimal streaming ZIP writer for the parent's download (SS-166).
//
// Entries are stored, not compressed: drawings (PNG, JPEG, WebP) and
// recordings are compressed already, and storing keeps the CPU cost to one
// CRC-32 pass. Each entry's CRC goes in a data descriptor after its bytes
// (general-purpose flag bit 3), so an object is streamed straight from R2
// into the archive without being held in memory. The sizes are known before
// the first byte (they come from D1), so the archive's exact length is too:
// R2 needs it to accept a stream (`zipLength`). Plain ZIP, no ZIP64: the
// export's own limits keep it far below 4 GiB and 65,535 entries.

/** An entry whose bytes are already in memory (the JSON, the read-me). */
export interface ZipBytesEntry {
  readonly name: string;
  readonly bytes: Uint8Array;
}

/** An entry streamed when its turn comes (an R2 object). `size` must be exact. */
export interface ZipStreamEntry {
  readonly name: string;
  readonly size: number;
  open(): Promise<ReadableStream<Uint8Array> | null>;
}

export type ZipEntry = ZipBytesEntry | ZipStreamEntry;

/** An entry's bytes didn't match its declared size, or its object was missing. Nothing usable was written. */
export class ZipEntryMismatchError extends Error {
  override readonly name = "ZipEntryMismatchError";
  constructor(readonly reason: "missing" | "size") {
    super("A ZIP entry did not match its declared size");
  }
}

const localHeaderBytes = 30;
const dataDescriptorBytes = 16;
const centralHeaderBytes = 46;
const endRecordBytes = 22;
const maxEntries = 0xffff;
const maxOffset = 0xffffffff;

// Bit 3: CRC and sizes follow the data. Bit 11: names are UTF-8.
const flags = 0x0008 | 0x0800;
const versionNeeded = 20;

const encoder = new TextEncoder();

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (ISO-HDLC, as ZIP uses), continued from `crc` for streaming. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (let i = 0; i < bytes.length; i++) c = (crcTable[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)) >>> 0;
  return ~c >>> 0;
}

function sizeOf(entry: ZipEntry): number {
  return "bytes" in entry ? entry.bytes.byteLength : entry.size;
}

function nameBytes(name: string): Uint8Array {
  // Names are built by the export from fixed words, numbers and a cleaned-up
  // nickname: printable ASCII, relative, no "..". Refuse anything else.
  if (!/^[\x20-\x7e]{1,200}$/.test(name) || name.startsWith("/") || name.split("/").some((part) => part === ".." || part === "")) {
    throw new Error("ZIP entry name not allowed");
  }
  return encoder.encode(name);
}

/** The exact byte length of the archive these entries make. */
export function zipLength(entries: readonly ZipEntry[]): number {
  if (entries.length > maxEntries) throw new Error("Too many ZIP entries");
  let total = endRecordBytes;
  for (const entry of entries) {
    const n = nameBytes(entry.name).byteLength;
    total += localHeaderBytes + n + sizeOf(entry) + dataDescriptorBytes + centralHeaderBytes + n;
  }
  if (total > maxOffset) throw new Error("ZIP too large without ZIP64");
  return total;
}

/** MS-DOS date and time fields, in UTC. */
function dosDateTime(at: Date): { readonly time: number; readonly date: number } {
  const year = Math.min(Math.max(at.getUTCFullYear(), 1980), 2107);
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

interface Written {
  readonly name: Uint8Array;
  readonly crc: number;
  readonly size: number;
  readonly offset: number;
}

function localHeader(name: Uint8Array, at: { time: number; date: number }): Uint8Array {
  const out = new Uint8Array(localHeaderBytes + name.byteLength);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x04034b50, true);
  v.setUint16(4, versionNeeded, true);
  v.setUint16(6, flags, true);
  v.setUint16(8, 0, true); // stored
  v.setUint16(10, at.time, true);
  v.setUint16(12, at.date, true);
  // CRC and sizes are zero here; the data descriptor carries them (bit 3).
  v.setUint16(26, name.byteLength, true);
  out.set(name, localHeaderBytes);
  return out;
}

function dataDescriptor(crc: number, size: number): Uint8Array {
  const out = new Uint8Array(dataDescriptorBytes);
  const v = new DataView(out.buffer);
  v.setUint32(0, 0x08074b50, true);
  v.setUint32(4, crc, true);
  v.setUint32(8, size, true);
  v.setUint32(12, size, true);
  return out;
}

function centralDirectory(written: readonly Written[], at: { time: number; date: number }, offset: number): Uint8Array {
  const size = written.reduce((sum, w) => sum + centralHeaderBytes + w.name.byteLength, 0);
  const out = new Uint8Array(size + endRecordBytes);
  const v = new DataView(out.buffer);
  let p = 0;
  for (const w of written) {
    v.setUint32(p, 0x02014b50, true);
    v.setUint16(p + 4, versionNeeded, true);
    v.setUint16(p + 6, versionNeeded, true);
    v.setUint16(p + 8, flags, true);
    v.setUint16(p + 10, 0, true);
    v.setUint16(p + 12, at.time, true);
    v.setUint16(p + 14, at.date, true);
    v.setUint32(p + 16, w.crc, true);
    v.setUint32(p + 20, w.size, true);
    v.setUint32(p + 24, w.size, true);
    v.setUint16(p + 28, w.name.byteLength, true);
    // Extra field, comment, disk number, attributes: all zero.
    v.setUint32(p + 42, w.offset, true);
    out.set(w.name, p + centralHeaderBytes);
    p += centralHeaderBytes + w.name.byteLength;
  }
  v.setUint32(p, 0x06054b50, true);
  v.setUint16(p + 8, written.length, true);
  v.setUint16(p + 10, written.length, true);
  v.setUint32(p + 12, size, true);
  v.setUint32(p + 16, offset, true);
  return out;
}

async function* zipChunks(entries: readonly ZipEntry[], modifiedAt: Date): AsyncGenerator<Uint8Array> {
  const at = dosDateTime(modifiedAt);
  const written: Written[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = nameBytes(entry.name);
    const header = localHeader(name, at);
    yield header;
    let crc = 0;
    let size = 0;
    if ("bytes" in entry) {
      crc = crc32(entry.bytes);
      size = entry.bytes.byteLength;
      if (size > 0) yield entry.bytes;
    } else {
      const body = await entry.open();
      if (body === null) throw new ZipEntryMismatchError("missing");
      const reader = body.getReader();
      let finished = false;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > entry.size) throw new ZipEntryMismatchError("size");
          crc = crc32(value, crc);
          yield value;
        }
        finished = true;
      } finally {
        // On an error, or the archive being cancelled mid-entry, stop reading the object.
        if (!finished) await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      if (size !== entry.size) throw new ZipEntryMismatchError("size");
    }
    yield dataDescriptor(crc, size);
    written.push({ name, crc, size, offset });
    offset += header.byteLength + size + dataDescriptorBytes;
  }
  yield centralDirectory(written, at, offset);
}

/**
 * The archive as a stream, one entry at a time: a stream entry is opened only
 * when the archive reaches it, so at most one object is in flight. Errors
 * (an object gone or a different size) error the stream, so whatever stores
 * it fails rather than keeping a broken archive.
 */
export function zipStream(entries: readonly ZipEntry[], modifiedAt: Date): ReadableStream<Uint8Array> {
  const chunks = zipChunks(entries, modifiedAt);
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await chunks.next();
        if (next.done) controller.close();
        else controller.enqueue(next.value);
      } catch (error) {
        controller.error(error);
      }
    },
    async cancel() {
      await chunks.return(undefined);
    },
  });
}
