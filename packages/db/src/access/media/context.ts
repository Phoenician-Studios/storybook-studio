// What the media functions need besides the database: the R2 bucket and the
// signing secret. The app builds one per request from its bindings
// (apps/web/lib/bindings.ts); tests use a local R2 from Wrangler.

/** The subset of the Workers R2 binding the media functions use. */
export interface MediaBucket {
  get(key: string): Promise<MediaObjectBody | null>;
  put(
    key: string,
    value: ArrayBuffer,
    options: { readonly httpMetadata: { readonly contentType: string } },
  ): Promise<unknown>;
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
