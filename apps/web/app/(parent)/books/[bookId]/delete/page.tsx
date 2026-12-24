import { AccessDeniedError, getGrownUpPinStatus, listFamilyBooks } from "@storybook-studio/db/access";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { GrownUpPinGate } from "@/components/grownUp/GrownUpPinGate";
import { BookCover } from "@/components/parent/BookCover";
import { BackLink } from "@/components/ui/BackLink";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Notice } from "@/components/ui/Notice";
import { TextLink } from "@/components/ui/TextLink";
import { currentParent } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { deleteBookAction } from "@/lib/books/deleteAction";
import { bookName } from "@/lib/books/name";
import { bookDeletePathFor } from "@/lib/grownUp/paths";

export const metadata: Metadata = { title: "Delete a book" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const errors: Readonly<Record<string, string>> = {
  confirm: "Tick the box to say you want to delete this book.",
  pin: "Enter your grown-up PIN first, then try again.",
  held: "We can’t delete this right now. Please contact us and we’ll help.",
  ordered: "A printed copy of this book is still being made. You can delete it once that copy has shipped.",
  failed: "We couldn’t delete this book. Please try again.",
};

// Deleting a book (SS-230): what goes, the grown-up PIN, and a tick before the
// button. Only a book on the family's own shelf, read as the verified parent;
// any other is "not found". Everything is checked again when it is deleted.
export default async function DeleteBookPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ bookId: string }>;
  readonly searchParams: Promise<{ error?: string; pinError?: string }>;
}) {
  const { bookId } = await params;
  const parent = await currentParent();
  if (!parent) redirect("/sign-in");
  const here = bookDeletePathFor(bookId);
  if (here === null) notFound();
  const { db } = await getBindings();
  const ctx = { db, actor: parent };
  const [books, pin] = await Promise.all([listFamilyBooks(ctx, parent.familyId), getGrownUpPinStatus(ctx, parent.familyId)]).catch((error: unknown) => {
    if (error instanceof AccessDeniedError) notFound();
    throw error;
  });
  const book = books.find((b) => b.id === bookId);
  if (!book) notFound();
  const name = bookName(book);
  const { error, pinError } = await searchParams;

  return (
    <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-8 text-ink sm:px-8">
      <BackLink href="/family">Back to your bookshelf</BackLink>
      <h1 className="text-[34px] leading-[1.1] font-semibold wrap-anywhere">Delete “{name}”?</h1>
      {error ? (
        <Notice role="alert" tone="danger">
          {errors[error] ?? errors.failed}
        </Notice>
      ) : null}
      <Card aria-labelledby="goes-h" padding="md">
        <div className="flex flex-col gap-5 sm:flex-row">
          <div className="w-36 flex-none">
            <BookCover bookId={book.id} title={name} />
          </div>
          <div className="flex flex-col gap-3 leading-relaxed">
            <h2 id="goes-h" className="text-[22px] font-semibold">
              This can’t be undone
            </h2>
            <p>We’ll delete the whole book, for everyone who works on it:</p>
            <ul className="list-disc pl-5">
              <li>its plan, words, drawings, cover and recordings</li>
              <li>its earlier versions and AI helper history</li>
              <li>its PDF, and any share links, which stop working at once</li>
            </ul>
            <p className="text-ink-muted">
              Characters your family saved from it stay in “My characters”. Any download of your family’s data you haven’t collected yet is
              deleted too; you can make a new one.
            </p>
            <p className="text-ink-muted">
              Want a copy first? <TextLink href="/settings/privacy">Download your family’s data</TextLink>
            </p>
          </div>
        </div>
      </Card>
      {pin.unlocked && parent.grownUpPinVerified ? (
        <Card as="div" padding="md">
          <form action={deleteBookAction} className="flex flex-col gap-4">
            <input type="hidden" name="bookId" value={book.id} />
            <label className="flex min-h-control items-center gap-3 font-strong">
              <input type="checkbox" name="confirmDelete" value="yes" required className="h-5 w-5 flex-none accent-teal" />
              <span className="min-w-0 wrap-anywhere">I want to delete “{name}” and everything in it</span>
            </label>
            <Button type="submit" variant="danger" className="self-start">
              Delete this book
            </Button>
          </form>
        </Card>
      ) : (
        <GrownUpPinGate status={pin} next={here} purpose="delete a book" error={pinError} id="delete-pin" />
      )}
    </main>
  );
}
