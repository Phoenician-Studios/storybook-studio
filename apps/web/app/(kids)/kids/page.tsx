import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { SignOutButton } from "@/components/account/SignOutButton";
import { ChildAvatar } from "@/components/children/ChildAvatar";
import { PicturePad } from "@/components/kids/PicturePad";
import { currentKidMode, kidModeProfiles } from "@/lib/auth";
import { startKidModeAction } from "@/lib/kids/actions";

export const metadata: Metadata = { title: "Who’s making a book today?" };

// Per request: it depends on the session.
export const dynamic = "force-dynamic";

const focus = "focus-visible:outline-4 focus-visible:outline-offset-3 focus-visible:outline-marigold";

const errors: Record<string, string> = {
  wrong_pin: "Oops, those aren’t your pictures. Try again!",
  rate_limited: "Let’s take a little break. Ask a grown-up, or try again soon.",
  invalid: "Tap 4 pictures, then Open my books.",
  failed: "Something went wrong. Ask a grown-up to help.",
};

const lockIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="5" y="10" width="14" height="10" rx="2" />
    <path d="M8 10V7a4 4 0 018 0v3" />
  </svg>
);

function Header() {
  return (
    <header className="flex items-center gap-4 px-4 py-5 sm:px-8">
      <svg width="44" height="44" viewBox="0 0 36 36" aria-hidden="true">
        <rect x="3" y="6" width="30" height="24" rx="5" fill="#0B6E6A" />
        <path d="M18 9v19M7 11c4-1 8 0 11 2 3-2 7-3 11-2" stroke="#FFF9F0" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <circle cx="27" cy="7" r="4" fill="#F4B23E" />
      </svg>
      <span className="font-story text-2xl font-semibold">Storybook Studio</span>
    </header>
  );
}

// Kid sign-in (SS-64), from the Kid sign-in board: pick who you are, then tap
// your secret pictures. Only on a device with an active parent session, and
// only once the grown-up has turned kid mode on, which locks the parent area
// on this device until they sign in again. All checked on the server.
export default async function KidsPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ child?: string; error?: string }>;
}) {
  const session = await currentKidMode();

  if (session.state === "signed_out") {
    return (
      <>
        <Header />
        <main className="mx-auto flex max-w-xl flex-col items-start gap-5 px-4 py-8">
          <h1 className="font-story text-4xl font-semibold">Ask a grown-up to sign in</h1>
          <p className="text-lg leading-relaxed">Kids sign in here after a grown-up signs in on this device.</p>
          <Link href="/sign-in" className={`inline-flex min-h-14 items-center gap-2.5 rounded-2xl bg-teal px-5 text-lg font-bold text-white ${focus}`}>
            {lockIcon}
            Grown-up sign-in
          </Link>
        </main>
      </>
    );
  }

  if (session.state === "parent") {
    return (
      <>
        <Header />
        <main className="mx-auto flex max-w-xl flex-col items-start gap-5 px-4 py-8">
          <h1 className="font-story text-[32px] font-semibold">Hand this device to your child</h1>
          <p className="leading-relaxed">
            Your child picks their avatar and taps their 4 secret pictures (their PIN). While kid mode is on, your settings,
            orders and sharing are locked on this device. To get back to them, tap “I’m a grown-up” and sign in again.
          </p>
          <form action={startKidModeAction}>
            <button type="submit" className={`min-h-14 rounded-2xl bg-teal px-5 text-lg font-bold text-white ${focus}`}>
              Start kid mode
            </button>
          </form>
          <Link href="/family" className="font-bold text-teal">
            Back to your family
          </Link>
        </main>
      </>
    );
  }

  if (session.child) redirect("/kids/home");

  const kids = await kidModeProfiles();
  const { child, error } = await searchParams;
  const selected = kids.find((k) => k.id === child) ?? (kids.length === 1 ? kids[0] : undefined);
  const message = error ? (errors[error] ?? errors.failed) : null;

  return (
    <>
      <Header />
      <main className="flex flex-col gap-8 px-4 pb-10 sm:px-12 lg:flex-row">
        <section aria-labelledby="who-h" className="flex flex-col gap-5 lg:w-[430px] lg:flex-none">
          <h1 id="who-h" className="font-story text-4xl leading-tight font-semibold sm:text-[44px]">
            Who’s making a book today?
          </h1>
          {kids.length === 0 ? (
            <p className="text-lg">No kids yet. Ask a grown-up to add you.</p>
          ) : (
            <ul className="grid grid-cols-2 gap-4">
              {kids.map((kid) => {
                const isSelected = kid.id === selected?.id;
                return (
                  <li key={kid.id}>
                    <Link
                      href={`/kids?child=${encodeURIComponent(kid.id)}`}
                      aria-current={isSelected ? "true" : undefined}
                      className={`flex flex-col items-center gap-2.5 rounded-[28px] border-[5px] bg-white px-2.5 pt-4 pb-4 text-ink shadow-md ${isSelected ? "border-teal" : "border-white"} ${focus}`}
                    >
                      <ChildAvatar avatar={kid.avatar} size={112} />
                      <span className="font-story text-[28px] font-semibold">{kid.nickname}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="flex flex-col gap-1">
            <SignOutButton
              label="I’m a grown-up"
              busyLabel="Locking…"
              icon={lockIcon}
              className="inline-flex min-h-[52px] items-center gap-2.5 self-start rounded-2xl border-2 border-sand bg-paper px-4 text-[17px] font-bold text-ink"
            />
            <p className="text-sm text-ink-muted">Grown-ups: this signs you out, so sign in again to get to your settings.</p>
          </div>
        </section>

        {selected ? (
          <section aria-labelledby="pw-h" className="flex flex-1 flex-col gap-5 rounded-[36px] bg-white p-6 shadow-lg sm:p-8">
            <div className="flex items-center gap-4">
              <ChildAvatar avatar={selected.avatar} size={64} />
              <h2 id="pw-h" className="font-story text-[28px] font-semibold sm:text-[32px]">
                Hi {selected.nickname}! Tap your 4 secret pictures
              </h2>
            </div>
            <p role="alert" aria-live="assertive" className="text-lg font-bold text-error empty:hidden">
              {message ?? ""}
            </p>
            <PicturePad key={`${selected.id}-${error ?? ""}`} childProfileId={selected.id} explorer={selected.ageBand === "9-12"} />
          </section>
        ) : kids.length > 0 ? (
          <section className="flex flex-1 items-center justify-center rounded-[36px] bg-white p-8 shadow-lg">
            <p className="font-story text-2xl font-semibold">Tap your picture to start.</p>
          </section>
        ) : null}
      </main>
    </>
  );
}
