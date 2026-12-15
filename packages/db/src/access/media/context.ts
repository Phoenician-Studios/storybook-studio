// What the media functions need besides the database: the R2 bucket and the
// signing secret. The app builds one per request from its bindings
// (apps/web/lib/bindings.ts); tests use a local R2 from Wrangler.

/** The subset of the Workers R2 binding the media functions use. */
export interface MediaBucket {
  /** With `range`, only those bytes (preflight reads a picture's header, SS-95). */
  get(key: string, options?: { readonly range: { readonly offset: number; readonly length: number } }): Promise<MediaObjectBody | null>;
  /**
   * With `onlyIf: { etagDoesNotMatch: "*" }` the write happens only if no
   * object exists under the key yet; otherwise R2 returns null and leaves the
   * existing object alone.
   */
  put(
    key: string,
    /** A stream only with a known length (Workers' FixedLengthStream), as for the download ZIP (SS-166). */
    value: ArrayBuffer | ReadableStream<Uint8Array>,
    options: {
      readonly httpMetadata: { readonly contentType: string };
      readonly onlyIf: { readonly etagDoesNotMatch: "*" };
    },
  ): Promise<object | null>;
  /** Delete objects (SS-66). Deleting a key that doesn't exist is not an error, so a retry is safe. */
  delete(keys: string | string[]): Promise<void>;
}

export interface MediaObjectBody {
  readonly body: ReadableStream;
  readonly size: number;
  readonly httpMetadata?: { readonly contentType?: string };
}

export interface MediaContext {
  readonly bucket: MediaBucket;
  /** The MEDIA_SIGNING_KEY secret: base64, at least 32 random bytes. */
  readonly signingSecret: string | undefined;
  /** Milliseconds since the epoch. Tests pass a fixed clock. */
  readonly now?: () => number;
}

export function clock(media: MediaContext): number {
  return media.now ? media.now() : Date.now();
}
