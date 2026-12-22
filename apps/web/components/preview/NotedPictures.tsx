import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import type { NotedPictureView } from "@/lib/preview/notedPicturesView";

// The pictures the safety check let through with a note for the parent
// (SS-205): action or fantasy violence, such as a knight with a sword. Shown
// above "Grown-up approval", and before a new share link (SS-103), so the parent decides knowing about them. Shows
// nothing for a book without any.
export function NotedPictures({ pictures, next = "approve the book" }: { readonly pictures: readonly NotedPictureView[]; /** What the parent can do once happy with them. */ readonly next?: string }) {
  if (pictures.length === 0) return null;
  return (
    <Card aria-labelledby="noted-pictures-h" gap={4}>
      <h2 id="noted-pictures-h" className="text-[22px] font-semibold">
        Pictures to look at
      </h2>
      <Notice tone="warning">
        Our safety check noticed some action or fantasy violence in {pictures.length === 1 ? "this picture" : "these pictures"}. If you’re happy with{" "}
        {pictures.length === 1 ? "it" : "them"}, you can {next}.
      </Notice>
      <ul className="grid gap-4 sm:grid-cols-2">
        {pictures.map((picture) => (
          <li key={`${picture.name}-${picture.assetId}`} className="flex flex-col gap-1.5">
            {picture.imageUrl === null ? (
              <p className="leading-relaxed">We can’t show this picture right now. Reload the page to try again.</p>
            ) : (
              // eslint-disable-next-line @next/next/no-img-element -- a signed, short-lived URL
              <img src={picture.imageUrl} alt={`The picture: ${picture.name}`} className="aspect-square w-full rounded-card border-card border-line bg-white object-contain" />
            )}
            <span className="font-strong">{picture.name}</span>
            {picture.aiLabel === null ? null : <span className="text-sm text-ink-muted">{picture.aiLabel}</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}
