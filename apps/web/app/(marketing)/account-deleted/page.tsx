import { accountDeletionKeeps, retentionPeriods } from "@storybook-studio/policy";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Your account is deleted", robots: { index: false } };

// Where a parent lands after deleting the whole account (SS-165). They are
// signed out by then (their sessions went with the account), so this page is
// public and static: no session, no data access, nothing about the family.
export default function AccountDeletedPage() {
  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-5 p-8 text-ink">
      <h1 className="text-3xl font-semibold">Your account is deleted</h1>
      <p role="status" className="leading-relaxed">
        We’ve deleted your children’s profiles, their books, drawings and recordings, and your parent account, and
        signed you out. Files leave our storage within {retentionPeriods.deletionRequestTargetDays} days, and copies in
        our backups within {retentionPeriods.backupDays} days.
      </p>
      <section aria-labelledby="kept-h" className="flex flex-col gap-2">
        <h2 id="kept-h" className="text-xl font-semibold">
          What we keep
        </h2>
        <ul className="flex list-disc flex-col gap-1 pl-5 leading-relaxed">
          {accountDeletionKeeps.map((k) => (
            <li key={k.id}>
              <span className="font-strong">{k.data}</span>: {k.keptFor.toLowerCase()}.
            </li>
          ))}
        </ul>
      </section>
      <Link href="/" className="self-start font-strong text-teal">
        Back to Storybook Studio
      </Link>
    </main>
  );
}
