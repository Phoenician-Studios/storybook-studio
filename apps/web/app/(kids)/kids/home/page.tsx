import { AccessDeniedError, getChildProfile, listFamilyTurns, listMyChildBooks, type ChildProfileView, type MyChildBook, type TurnOnBook } from "@storybook-studio/db/access";
import Link from "next/link";
import { turnSentence } from "@/components/editor/TurnPanel";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ChildAvatar } from "@/components/children/ChildAvatar";
import { MyBooks } from "@/components/kids/MyBooks";
import { currentChild } from "@/lib/auth";
import { getBindings } from "@/lib/bindings";
import { switchChildAction } from "@/lib/kids/actions";
import { startStoryAction } from "@/lib/planner/actions";

export const metadata: Metadata = { title: "My books" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

// The signed-in child's home (SS-64). Only a child signed in under this
// device's parent session gets here; the profile is read through the policy
// layer as that child (a child reads only their own profile), as are
// the books they work on (SS-217), so a book they leave can be opened again.
export default async function KidHomePage() {
  const child = await currentChild();
  if (!child) redirect("/kids");
  const { db } = await getBindings();
  let profile: ChildProfileView | null = null;
  let myTurns: TurnOnBook[] = [];
  let books: MyChildBook[] = [];
  try {
    profile = await getChildProfile({ db, actor: child }, child.childProfileId);
    // "Your turn" (SS-89): only here, inside the app; never an alert to a child.
    myTurns = (await listFamilyTurns({ db, actor: child }, child.familyId)).filter((t) => t.isMine);
    books = await listMyChildBooks({ db, actor: child });
  } catch (error) {
    if (!(error instanceof AccessDeniedError)) throw error;
  }
  // The policy refused (the session layer already drops a child once VPC is
  // gone, so this is a race): never trap the device, always offer "All done".
  if (!profile) {
    return (
      <main className="mx-auto flex max-w-2xl flex-col items-start gap-6 px-4 py-10">
        <h1 className="font-story text-4xl font-semibold">Ask a grown-up to help</h1>
        <DoneButton />
      </main>
    );
  }

  return (
    <main className="mx-auto flex max-w-2xl flex-col items-start gap-6 px-4 py-10">
      <div className="flex items-center gap-4">
        <ChildAvatar avatar={profile.avatar} size={96} />
        <h1 className="font-story text-4xl font-semibold">Hi {profile.nickname}!</h1>
      </div>
      {myTurns.length > 0 ? (
        <section aria-labelledby="my-turns" className="flex w-full flex-col gap-3 rounded-[26px] border-[3px] border-marigold bg-[#FDEFD3] p-5">
          <h2 id="my-turns" className="font-story text-3xl font-semibold">
            Your turn!
          </h2>
          <ul className="flex flex-col gap-2">
            {myTurns.map((t) => (
              <li key={t.bookId}>
                <Link
                  href={t.pageNumber === null ? `/books/${encodeURIComponent(t.bookId)}/plan` : `/books/${encodeURIComponent(t.bookId)}/pages/${t.pageNumber}`}
                  className={`flex min-h-[60px] flex-col justify-center rounded-[18px] bg-white px-5 py-2 text-lg ${focus}`}
                >
                  <span className="font-bold">{t.title || "Your book"}</span>
                  <span>{sentenceCase(turnSentence(t, "mine"))}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <form action={startStoryAction}>
        <button
          type="submit"
          className={`inline-flex min-h-[60px] items-center gap-2.5 rounded-[18px] bg-teal px-6 text-xl font-bold text-white ${focus}`}
        >
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
            <path d="M4 5h6a2 2 0 012 2v12a2 2 0 00-2-2H4zM20 5h-6a2 2 0 00-2 2v12a2 2 0 012-2h6z" />
          </svg>
          Start a story
        </button>
      </form>
      <MyBooks books={books} />
      <DoneButton />
    </main>
  );
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function DoneButton() {
  return (
    <form action={switchChildAction}>
      <button type="submit" className={`inline-flex min-h-14 items-center gap-2.5 rounded-2xl border-2 border-sand bg-white px-5 text-lg font-bold text-ink ${focus}`}>
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
          <path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10" />
        </svg>
        All done
      </button>
    </form>
  );
}
