/**
 * The Worker has no usable MEDIA_SIGNING_KEY secret (missing, not base64, or
 * shorter than 32 bytes). Media then fails closed: no URL is issued and none
 * is served. Boundaries map it to a generic 503.
 */
export class MediaNotConfiguredError extends Error {
  override readonly name = "MediaNotConfiguredError";
  constructor() {
    super("Media storage is not configured");
  }
}
