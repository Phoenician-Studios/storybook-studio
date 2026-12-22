// What a share link that doesn't work shows (SS-103). The same words for
// every reason (unknown, run out, turned off, changed, being checked), so
// nobody learns anything about the family or the book.
export default function SharedBookNotFound() {
  return (
    <div className="min-h-screen bg-paper-kid">
      <main className="mx-auto flex max-w-2xl flex-col gap-3 p-6 font-body text-ink">
        <h1 className="text-[28px] font-semibold">This link doesn’t work</h1>
        <p className="text-lg leading-relaxed">Links to shared books stop working after a while. Ask the grown-up who sent it to you for a new one.</p>
      </main>
    </div>
  );
}
