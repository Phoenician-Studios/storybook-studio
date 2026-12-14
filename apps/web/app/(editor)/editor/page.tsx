import type { Metadata } from "next";
import { PageEditor } from "@/components/editor/PageEditor";

export const metadata: Metadata = { title: "Editor" };

// One page to write on. Nothing is loaded or saved yet: pages are stored once
// child profiles and consent land (SS-63, SS-61), so this route has no data access.
export default function EditorPage() {
  return (
    <main className="min-h-screen bg-paper-kid p-6 font-body text-ink">
      <h1 className="sr-only">Page editor</h1>
      <PageEditor trim="hardcover_8_5x8_5" />
    </main>
  );
}
