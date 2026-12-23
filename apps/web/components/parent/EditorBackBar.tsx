import { BackLink } from "@/components/ui/BackLink";

// The parent's way out of the planner, editor and viewer (SS-216): a slim bar
// in the grown-up look above the book. Only a signed-in parent sees it; in kid
// mode there is no parent, so a child never gets a link to the family area.
export function EditorBackBar() {
  return (
    <div data-parent-bar="" className="border-b border-line bg-white font-sans">
      <div className="mx-auto flex max-w-6xl px-4 sm:px-8">
        <BackLink href="/family">Back to your bookshelf</BackLink>
      </div>
    </div>
  );
}
