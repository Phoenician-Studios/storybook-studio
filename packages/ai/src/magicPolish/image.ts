// Image bytes Magic Polish sends and receives (SS-83): PNG, JPEG or WebP,
// recognised by their first bytes, never by a claimed type alone.

export const magicPolishImageTypes = ["image/png", "image/jpeg", "image/webp"] as const;
export type MagicPolishImageType = (typeof magicPolishImageTypes)[number];

/** Largest drawing sent and largest image accepted back (the media store's upload limit). */
export const magicPolishMaxImageBytes = 15 * 1024 * 1024;

/** The type the bytes really are, or null. */
export function sniffImageType(bytes: Uint8Array): MagicPolishImageType | null {
  const at = (i: number) => bytes[i];
  if (bytes.length >= 8 && at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47 && at(4) === 0x0d && at(5) === 0x0a && at(6) === 0x1a && at(7) === 0x0a) {
    return "image/png";
  }
  if (bytes.length >= 3 && at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return "image/jpeg";
  if (bytes.length >= 12 && at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50) {
    return "image/webp";
  }
  return null;
}

/** True when `bytes` are a non-empty image of `contentType`, within the size limit. */
export function isAcceptedImage(bytes: Uint8Array, contentType: string): contentType is MagicPolishImageType {
  return bytes.byteLength > 0 && bytes.byteLength <= magicPolishMaxImageBytes && sniffImageType(bytes) === contentType;
}
