import { crc32 as nodeCrc32 } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, zipLength, zipStream, ZipEntryMismatchError, type ZipEntry } from "../src/access/dataExport/zip";

// The streaming ZIP writer behind the download ZIP (SS-166). The archive's
// structure and CRCs are checked end to end in test/access/dataExport.authz.test.ts.
// Synthetic bytes only.

const at = new Date(Date.UTC(2026, 11, 14, 10, 30, 12));
const bytes = (length: number) => Uint8Array.from({ length }, (_, i) => (i * 13) & 0xff);
const streamOf = (data: Uint8Array) => async () => new Response(data).body;
const collect = async (entries: readonly ZipEntry[]) => new Uint8Array(await new Response(zipStream(entries, at)).arrayBuffer());

describe("crc32", () => {
  it("matches the standard check value and node:zlib, also when continued chunk by chunk", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    const data = bytes(100_000);
    expect(crc32(data)).toBe(nodeCrc32(data));
    expect(crc32(data.subarray(40_000), crc32(data.subarray(0, 40_000)))).toBe(nodeCrc32(data));
    expect(crc32(new Uint8Array(0))).toBe(0);
  });
});

describe("zipStream and zipLength", () => {
  it("streams exactly the length planned up front", async () => {
    const entries: ZipEntry[] = [
      { name: "root/README.txt", bytes: new TextEncoder().encode("synthetic") },
      { name: "root/empty.json", bytes: new Uint8Array(0) },
      { name: "root/1-Kid/drawings/drawing-001.png", size: 70_000, open: streamOf(bytes(70_000)) },
    ];
    const zip = await collect(entries);
    expect(zip.byteLength).toBe(zipLength(entries));
    // Ends with the end-of-central-directory record for 3 entries.
    const v = new DataView(zip.buffer);
    expect(v.getUint32(zip.byteLength - 22, true)).toBe(0x06054b50);
    expect(v.getUint16(zip.byteLength - 12, true)).toBe(3);
  });

  it("errors the stream when an object is missing, longer or shorter than declared", async () => {
    const missing: ZipEntry = { name: "root/a.png", size: 10, open: async () => null };
    const longer: ZipEntry = { name: "root/b.png", size: 10, open: streamOf(bytes(11)) };
    const shorter: ZipEntry = { name: "root/c.png", size: 10, open: streamOf(bytes(9)) };
    await expect(collect([missing])).rejects.toMatchObject({ reason: "missing" });
    await expect(collect([longer])).rejects.toBeInstanceOf(ZipEntryMismatchError);
    await expect(collect([shorter])).rejects.toMatchObject({ reason: "size" });
  });

  it("refuses absolute, parent-relative, empty or non-ASCII names", () => {
    for (const name of ["/root/a.png", "root/../a.png", "root//a.png", "", "root/ä.png", "root/a\n.png"]) {
      expect(() => zipLength([{ name, bytes: new Uint8Array(1) }])).toThrow(/name not allowed/);
    }
  });
});
