# Private family share links (SS-103, SS-105)

Product plan §5 Digital: "Private family share link (expiring, view-only)". Added 2026-12-22. Positions marked **interim** are interim, pending attorney review **[ATTORNEY]**. Nothing here is legal advice.

A parent makes a link to one approved book and sends it to a relative. Whoever holds it sees that book's pages and nickname credits, with no account, for 7 days.

**Off by default.** The `family-share-links` flag ([feature-flags.md](feature-flags.md)) is off by default and fails closed. Off: the parent's page is "not found", no link can be made and no link opens. Turning it on is the owner's call.

## Rules

| Rule | How |
|---|---|
| Only a parent makes a link | `book.createShareLink`: the family's parent. Never a child, a co-author, staff or a job |
| Its own consent | The separate `share_links` toggle, off by default, plus VPC. Checked by the policy and again in the SQL that writes the link |
| Grown-up PIN for each link | The PIN gate must be open, and asking for a link spends that PIN entry first (`spendGrownUpUnlock`), so one entry makes one link, even from two tabs |
| Only an approved book | `approved` or `printed`, at the exact content revision, with no open flag, no staff hold, no hidden picture and no legal hold (`packages/db/src/access/shareGate.ts`) |
| No kept personal details | A personal-information flag the parent kept for their private print (SS-173) still holds a share link: a reviewer decides |
| The parent saw the noted pictures | The share page shows the same "Pictures to look at" as the approval (SS-205), and the server refuses a link that skipped one |
| No other people's characters | The parent ticks a box for each link: no characters, logos or artwork from TV, films, games, books or brands (interim legal positions, SS-111) |
| Unguessable | 32 random bytes. Only the SHA-256 is stored; the link is shown once and never logged |
| Expires by default | `retentionPeriods.shareLinkDays`: 7 days. There is no longer option |
| At most 10 working links per book | `maxShareLinksPerBook` |

## When a link stops working

At once, for the page and for its pictures (every picture request checks the link again, and no picture is cached, so a turned-off link leaves only what is already on a screen):

- it runs out;
- the parent turns it off (**Turn off** on the book's share page: no PIN and no consent needed, so sharing can always be stopped);
- the parent turns the `share_links` toggle off or withdraws VPC. A trigger (migration 0039) turns off every link of the family inside the statement that records the withdrawal. Giving the consent again brings none back;
- the book changes. A link shows the version the parent approved it for, so approving the changed book again needs a new link;
- a flag, a staff hold, a legal hold or image moderation holds the book (the link works again if the hold ends and nothing changed);
- the book, the family or the account is deleted (cascade);
- the flag is switched off (pictures of a page already open can load for up to 5 minutes more: serving a picture checks the link, not the flag. This is the flag only, not a link the parent turned off).

Every link that doesn't work shows the same page, "This link doesn’t work", with a 404. It never says why.

## What the holder sees

`/share/<secret>`: the web flipbook ([flipbook-viewer.md](flipbook-viewer.md)) with the book's title and its credit line.

| Shown | Never shown |
|---|---|
| The pages' words, as each layout prints them, with personal details taken out | Words or pictures a layout doesn't print |
| The pages' pictures, with the "AI helper" label on AI versions | Author photos (they don't exist yet, SS-91, and the shared copy never reads that column) |
| The "Original art" spread when the parent chose it | The cover's words (blurb, dedication), which the flipbook doesn't show |
| Credits by nickname ("Story and art by Pip") | Age bands, avatars, parents' names, anyone's IDs, other books |

**Taking out personal details.** `maskPersonalInfo` (`packages/text-scan/src/mask.ts`) replaces each sentence in which the local checks find a phone number, address, email, web address, school or full name with "(private)". It works a sentence at a time so half an address never stays behind. The family's own copy doesn't change. It runs on every view, also on words a reviewer let through. It can't read words inside a drawing.

**View-only.** The holder is a `visitor` in the policy layer (`packages/policy`), confined to one action, `book.viewShared`, on the one link they hold. Every other action is denied before any rule runs. No read-aloud (see below), no likes, counts, comments or sign-up prompt.

**Not indexed, not tracked.** `noindex` in the page and as `X-Robots-Tag`, `Referrer-Policy: no-referrer` (the address is the key), a page title that doesn't name the book (chat apps fetch titles for previews), no cookie, no analytics, and no record of who opened a link. When it was opened is counted for the parent ([below](#who-opened-it-when-the-view-log-ss-105)). The page follows the child-screen rules: the strict CSP, the static third-party check and an E2E network audit ([network-audit.md](network-audit.md)).

**Pictures** are the usual 5-minute signed URLs, but each token names the share link and serving checks that link again (`shareLinkWorks`).

## Who opened it, when: the view log (SS-105)

The parent sees, for each link that is on, how often it was opened and the 5 latest opens: on the book's share page, and for all books on the privacy dashboard (`/settings/privacy`), with "Turn off" in both places.

**What is kept** (`share_link_view`): the link, the time to the minute, the kind of device (`phone`, `tablet`, `desktop`, `automated`, `other`), the browser family (`chrome`, `safari`, `firefox`, `edge`, `samsung`, `other`) and a count. **Never** an IP address, a user agent, a version, a location, a language, a referrer, a cookie or any identifier of the visitor. `apps/web/lib/share/visit.ts` turns the user agent into the two words and drops it; a test fails if the table gets another column. First-party, in D1; nothing runs in the visitor's browser.

**What counts as a view.** Every request that shows the book. It is recorded before the book is returned, and if it can't be recorded the book isn't shown.

- **Opens, not people.** One person reloading counts each time, and the parent's own visits count. Telling people apart would mean fingerprinting them. The screens say so.
- **One visitor can raise the count, not hide anything.** Views in the same minute from the same kind of device share a row, so reloading adds to a number. Past 2,000 rows for one link, views are kept to the hour. No view is dropped, whatever the traffic.
- **Bots and link previews** (chat apps load a link to preview it) are kept as `automated` and shown on their own line, not in the count.
- **The page's own refresh** (an open page asks for new picture URLs every few minutes) isn't a view. The browser's `Sec-Fetch-*` headers tell it apart. A request can fake those, so it is skipped only when the same kind of device opened the link in the last 24 hours; otherwise it counts.
- **Requests that show nothing** (a link that is off or ran out, a held or changed book) aren't recorded.

It is coarse, so it can be wrong: an iPad's Safari says it is a Mac and shows as a computer, and a visitor can send any user agent.

**Who may see it.** Only the family's parent, without the PIN: `book.listShareLinks` and `family.listShareLinks`. Never a child, a co-author, another family, staff or a staff view (SS-190).

## Code

| Where | What |
|---|---|
| `packages/db/src/access/shareLinks.ts` | `createShareLink`, `listShareLinks`, `revokeShareLink`; `openShareLink` (secret to visitor), `readSharedBook` (the shared copy); `purgeShareLinks` |
| `packages/db/src/access/shareLinkViews.ts` | The view log (SS-105): `recordShareView`, called only by `readSharedBook`, and the summaries. `listFamilyShareLinks` (shareLinks.ts) is the dashboard's list |
| `packages/db/src/schema/shareLink.ts` | `share_link`: family, book, hash, content revision, dates; `share_link_view`: the view log |
| `apps/web/app/(parent)/books/[bookId]/share/` | The parent's page, linked from the print checks of an approved book |
| `apps/web/app/(shared)/share/[token]/` | The shared page. Reads no session |
| `apps/web/lib/share/` | The flag check, the server actions and the flipbook view |

Creating and turning off a link are in `audit_log` (`share_link.created`, `share_link.revoked`): IDs, the revision, the expiry and the ticked box. Never the link, its hash or anything from the book.

## Retention

Schedule row `share_links` ([retention.md](retention.md)): 7 days, or until turned off. The hourly `share-links` rule deletes the row of every link that can't work any more, except while the family is on legal hold. No copy of the book is stored. Direct notice `direct-notice-2026-12-interim-19`.

The view log is deleted with its link (cascade): by that hourly rule once the link ran out, was turned off or is of an older version, and with the book, the family or the account. So the parent sees views only while a link is on. The views of links to a child's books are in the parent's download ([privacy-dashboard.md](privacy-dashboard.md)).

## Open decisions

1. **[ATTORNEY] Q3: is a private link a COPPA "disclosure", and how is consent captured at that moment?** Built as if it is: a separate toggle, the PIN for each link and the direct notice. The owner accepted the risk for a staging demo with synthetic data. Keep the flag off for real families until counsel answers.
2. **The expiry.** 7 days, short on purpose. The Settings mockup says 30. One constant changes it, with the notice text.
3. **[ATTORNEY] Human review.** The Legal Workplan §1 says share links need "personal-information stripping and human review"; the interim positions ask for human review of the gallery only. Today a person reviews only what the automatic checks flag, and nothing is shared until they clear it.
4. **[ATTORNEY] The own-work box.** The wording, and whether a parent's tick is enough (SS-111). The interim positions also ask for example pictures and a franchise-name warning, which aren't built.
5. **Read-aloud for someone outside the family.** Not offered ([flipbook-viewer.md](flipbook-viewer.md#open-decisions)).

6. **[ATTORNEY] The view log.** Whether a time, a device class and a browser family with no identifier need anything beyond the retention schedule row, and whether the shared page should tell visitors that opens are counted. It doesn't today.
7. **Views after a link is off.** They are deleted with the link's record, within about an hour. A parent who turns a link off because of odd views can't look at them afterwards. Keeping them longer needs a retention decision.

## Not designed

No board shows the share page, the view counts or the shared copy; the Settings board has only the toggle. Both are built from the grown-up skin's and the viewer's components and need a design pass.

## Tests

`packages/db/test/access/shareLinks.authz.test.ts` (allowed, denied, cross-family, expired, revoked, consent withdrawn, held, masked, purge, the view log), `apps/web/lib/share/visit.test.ts`, the policy matrix (`visitor`), `packages/text-scan/test/mask.test.ts`, the page and action tests next to the routes, `workers/jobs/src/handlers/data-export-cron.authz.test.ts` and `apps/web/e2e/share-links.spec.ts` (create, view, turn off, withdraw consent, network audit).
