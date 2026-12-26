import type { Metadata } from "next";
import { PageEditor, type EditorMode } from "@/components/editor/PageEditor";

export const metadata: Metadata = { title: "Editor" };

// One page to write and draw on. Nothing is loaded or saved yet: pages are
// stored once child profiles and consent land (SS-63, SS-61), so this route has
// no data access. Until profiles exist, `?mode=explorer` previews Explorer
// mode (layers); the child profile's mode replaces it with SS-63.
export default async function EditorPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { mode } = await searchParams;
  const editorMode: EditorMode = mode === "explorer" ? "explorer" : "junior";
  return (
    <main className="min-h-screen bg-paper-kid py-6 font-body text-ink">
      <div className="mx-auto max-w-6xl px-4 sm:px-8">
        <h1 className="sr-only">Page editor</h1>
        <PageEditor trim="hardcover_8_5x8_5" mode={editorMode} />
      </div>
    </main>
  );
}
