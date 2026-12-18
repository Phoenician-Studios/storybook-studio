# Media storage (R2) and signed URLs

Set up with Jira **SS-32**. Drawings, uploads, narration audio and print PDFs live in R2, one private bucket per environment (see [environments.md](environments.md)). Nobody reaches a bucket directly: files are read and written only through signed, short-lived URLs that the app issues after an authorization check.

## The buckets are private

| Check | dev, staging and production (checked 2026-12-14) |
|---|---|
| Public `r2.dev` URL | Off |
| Custom domains | None |
| CORS rules | None |
| Lifecycle rules | Abort incomplete multipart uploads after 7 days (Cloudflare default); **delete objects under `raw/` after 1 day** |

Never turn on the `r2.dev` URL, attach a custom domain or add a CORS rule to these buckets. The Worker reaches them only through its `MEDIA` binding.

## How a signed URL works

A signed URL is a same-origin path, `/media/<token>`, served by `apps/web/app/media/[token]/route.ts`.

1. **Issue.** A data-access function checks the policy, then signs a token:
   - `issueAssetDownloadUrl(ctx, media, assetId)` after `asset.read`.
   - `createAssetUpload(ctx, media, bookId, { kind, contentType, byteSize })` after `asset.upload`, which requires verifiable parental consent (`vpc`). It creates the `asset` row as `pending`. The editor uses it for a page's drawing PNG, then `setPageDrawing` puts the file on the page and deletes the one it replaces (SS-73).
2. **Redeem.** The route passes the token to `readSignedMedia` (GET) or `writeSignedMedia` (PUT) in `@storybook-studio/db/access`. They check the HMAC signature, the expiry and the operation, then re-check the `asset` row, and only then stream from or write to R2 through the binding.

| Property | Value |
|---|---|
| Lifetime | 5 minutes (`signedUrlTtlMs`). Tokens that claim more than 10 minutes are refused |
| Scope | One object, one operation (`get` or `put`) |
| Signature | HMAC-SHA256 with the `MEDIA_SIGNING_KEY` secret (WebCrypto). No R2 S3 access key is used |
| Uploads | `drawing` and `upload` kinds only; PNG, JPEG or WebP (no SVG); at most 15 MB; content type and size must match what was issued; each upload URL works once, even under concurrent requests (the R2 write is conditional on the object not existing yet) |
| Consent | Checked when the upload URL is issued and again when the bytes arrive |
| Deleted assets | Stop being served at once: every download re-reads the `asset` row |
| Refusals | Always a plain `404` (or `413` / `415` for a bad upload). The reason is never sent to the client |
| Response headers | `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Cross-Origin-Resource-Policy: same-origin`, `Referrer-Policy: no-referrer`. No cookies |
| Missing or weak secret | Fails closed: nothing is issued or served (`503`) |

**Image moderation (SS-107).** Every asset has a `moderation_status`. A `held` image (an upload, an AI image) or a `blocked` one is never issued a download URL and never served, even with a token issued earlier: only `passed` and (for now) `unchecked` images are. A reviewer opens a hidden image through `issueReviewPictureUrl`, whose token carries a review grant. See [image-moderation.md](image-moderation.md).

Tokens are bearer credentials while they last. Don't log them, store them or put them in emails or share links.

## Object keys

Keys are a prefix and a random UUID, nothing else: no family, child or book IDs, nicknames, file names or dates. The key isn't the asset ID either. The mapping from asset to key is only in D1.

| Prefix | What |
|---|---|
| `raw/` | Raw uploads (photos or scans of paper drawings, kind `upload`). Deleted when processed (SS-74, [paper-drawings.md](paper-drawings.md): the kept original, without its metadata, and the cleaned-up picture go under `media/`). The asset row gets `delete_after` = 1 day, and the bucket's lifecycle rule deletes anything under `raw/` after 1 day as a backstop |
| `media/` | Everything else: drawings, processed images, narration, snapshots, print PDFs, and the family's saved characters (SS-75: family-level `drawing` assets with no book, uploaded through `createCharacterUpload` after `character.create`, PNG only, at most 4 MB; [character-library.md](character-library.md)) |
| `export/` | A parent's PDF of an approved book (SS-104), one `book_pdf` row each: only a `book_pdf` token can name one, and the download needs the parent's session and PIN too; deleted within 24 hours ([book-pdf.md](book-pdf.md)). A parent's download ZIP (SS-166), one `data_export` row each. Only an `export` token can name one (an asset token can't), and the download needs the parent's session and PIN too. Deleted after the download, and by the nightly `data-exports` rule within 24 hours ([privacy-dashboard.md](privacy-dashboard.md#with-the-drawings-and-recordings-the-zip-ss-166)). A bucket lifecycle rule deleting `export/` after 1 day is the recommended backstop, like `raw/`; it is not set by this repo |

Deleting an `asset` row doesn't delete the R2 object by itself. A deletion queues the object's key in `media_deletion` in the same batch, deletes the object straight away, and the nightly retention sweep deletes anything left (SS-66, [privacy-dashboard.md](privacy-dashboard.md#the-media-deletion-queue)).

## The signing secret

`MEDIA_SIGNING_KEY` is base64 of at least 32 random bytes, a different value in each environment:

```
openssl rand -base64 32 | npx wrangler secret put MEDIA_SIGNING_KEY --env <dev|staging|production>
```

Run from `apps/web`. Locally, put a value in `apps/web/.dev.vars` (see `.dev.vars.example`). Rotating the key invalidates every URL in flight, which only costs a reload: they last 5 minutes anyway.

## Code

| Path | What |
|---|---|
| `packages/db/src/access/media/keys.ts` | Object keys |
| `packages/db/src/access/media/tokens.ts` | Signing and verifying tokens |
| `packages/db/src/access/media/issue.ts` | Issuing URLs, after `authorize()` |
| `packages/db/src/access/media/serve.ts` | Redeeming URLs |
| `packages/db/src/access/media/moderation.ts` | Image moderation (SS-107): what may be shown, `moderateAsset`, `moderateBookPictures` |
| `apps/web/lib/bindings.ts` | The only app module that reads the bindings |
| `apps/web/app/media/[token]/route.ts` | The GET and PUT route |
| `packages/db/test/access/media.authz.test.ts` | Allowed, denied and cross-family tests on a local D1 and R2 |
