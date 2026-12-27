# Storybook Studio — Product Plan (v1)

*Working name. Draft dated 2026-12-11.*

## 1. Vision

A website where **children, parents, or both together** write and illustrate their own storybook, then receive a **digital flipbook** and a **professionally printed book shipped to their door**.

> **You're the authors and illustrators. We're the publisher.**

### AI-powered, kid-made
We use AI to **amplify the child's imagination, not replace it**. The child's ideas, words and drawings always come first; AI makes them shine.

| Principle | What it means in the product |
|---|---|
| **Kid first, AI second** | Every AI feature starts from something the child made: a sketch, a sentence, a story idea. There is no "generate a book from a prompt" button |
| **The original is always kept** | Any AI-enhanced page keeps the child's original next to it. The kid picks which goes in the book, and the book can include a "behind the scenes" spread of the originals |
| **AI asks, the kid decides** | AI story coaching asks questions ("What is your dragon afraid of?"). It doesn't write the plot. *At AI level Full (owner decision, 2026-12-24, SS-234)* the author can also ask for one idea per page from their own finished plan; they choose whether to use them. *Also at Full (owner decision, 2026-12-26, SS-239)* the author can ask for a few storylines made from their own main character, setting and kind of story, take one whole or mix parts of several, and change anything. *Also at Full (owner decisions, 2026-12-24, SS-235, and 2026-12-26, SS-240)* the author, parent or child, can ask for a first draft of one page at a time and *(owner direction, 2026-12-26, SS-238)* of every empty page at once, then change any page. *Also at Full (owner decision, 2026-12-26, SS-237)* the author can also ask for storybook pictures of the words on one page |
| **Honest credits** | Each book shows "Story and art by Mia · polished with AI helpers" when AI was used, and "Story and art by Mia · some words drafted by AI" when the author added words AI drafted to a children's or family book (owner decision, 2026-12-26, SS-240) **[ATTORNEY]**. Magic Polish counts only for pages where an AI version is the chosen picture: when the child picks "Keep my drawing", that page's credit returns to the child (user decision, 2026-12-14, SS-172). A picture AI made from the page's words is credited to "an AI helper", never to a person (SS-237). The AI-use log still records every call |
| **Parents decide** | Parents set how much AI help each child gets: Off, Light (clean-up and coaching) or Full (illustration enhancement, animation, and storylines and page ideas from the child's own plan) |

### Working assumptions (confirm or change)
| Decision | Assumption |
|---|---|
| Ages | Kids 5–12, with two modes: **Junior** (5–8) and **Explorer** (9–12) |
| AI role | A core feature that **enhances** the child's own work; the child's creativity stays primary; parents set the level |
| First customer | Parents (direct to consumer). Classrooms come in phase 3 |
| Printing | Print-on-demand partner via API; no in-house printing |
| Market | US launch, English only |

---

## 2. Users and roles

| Role | Who | Can do |
|---|---|---|
| **Parent / guardian** (account owner) | Adult with a verified account | Gives COPPA consent, creates child profiles, writes books alone or with kids, approves anything a child wants to publish or print, pays |
| **Child creator** | Child profile under a parent account (no email or password; PIN or picture login) | Creates and edits their own books and shared books. Cannot buy, share publicly or message anyone outside the family |
| **Co-author** (invited adult) | Second parent, grandparent, relative | Joins a specific book by invitation, with permissions set by the parent |
| **Teacher** (phase 3) | Verified educator | Class roster, assignments, class anthology |
| **Admin / moderator** | Internal staff | Review queue, print QA, support. Signs in with a staff account (password and TOTP, no sign-up; accounts from an operator CLI), separate from parent accounts, under `/admin` behind Cloudflare Access (SS-171, 2026-12-14; [staff-auth.md](staff-auth.md)). For support, can view the app as a parent or their child, view-only, with a reason, a fixed banner and every page recorded; the parent isn't notified (SS-190, 2026-12-19; [staff-view.md](staff-view.md)) |

### Three ways to make a book
1. **Kid-authored:** the child leads and the parent approves at the end.
2. **Parent-authored:** the parent writes for their child, for example a bedtime story starring them. It gets the same guided tools in an adult-friendly mode.
3. **Co-authored (family book):** one book, several authors, each page credited ("Words by Mia, pictures by Dad").

---

## 3. The creation journey

```
Plan story → Write pages → Illustrate → Design cover & layout → Preview → Approve → Order print → Track shipment
```

### 3.1 Story planner
- **Junior:** a picture-card story spine: *Who is your hero? → Where do they live? → What goes wrong? → How do they fix it? → How does it end?* Read-aloud prompts, plus tap-to-pick answers or voice input.
- **Explorer:** a character sheet, setting, optional beginning/middle/end plot board, and story structures (adventure, mystery, friendship, "how-to", poems).
- **Parent mode:** the same structures plus templates such as bedtime story, first-day-of-school, new sibling, family-history and memory book.
  *Parent templates (SS-69, 2026-12-17):* the five templates are sets of prompts we wrote on the Explorer board (character and setting tips, a prompt per part). They fill in nothing and write nothing, so there is no one-click book. Only the family's parent can use them, on a book in parent mode; a child on that book sees that a grown-up is planning it.
  *More story types and templates (SS-133, 2026-12-20, Phase 2):* four more Explorer story types (fairy tale, funny story, animal tale, big feelings) and four more parent templates (birthday story, a big first, family trip, our pet). Same rules: prompts only, nothing filled in. The kid prompts ask about the story's characters, never about the child, and the new parent tips say a made-up place name works as well as a real one, so nothing nudges a family to put where they live or go to school into a book.
  *Several kinds in one story (SS-226, 2026-12-24):* "What kind of story?" takes more than one story type, and there are three more: valuable lesson, superhero and supervillain. Each one picked adds its own prompt to every part; a parent template's prompts still come first. Same rules: prompts only, nothing filled in.
  *The plot board is optional (SS-239, 2026-12-26, owner decision):* on the Explorer and parent boards, a named main character, a place and a kind of story (or a parent template) are enough to make the pages. The plot board stays closed until the author opens it. The Junior picture cards are unchanged.
  *AI storylines (SS-239, 2026-12-26, owner decision, built and switched off):* from those three answers, a button offers three different storylines, each with a beginning, a middle and an end. The author uses one whole, or mixes parts of several, and can ask for different ones; nothing is picked for them. What they use becomes ordinary plot cards with the "AI helper" label, which they can change, move or remove. Without a character, a place and a kind of story there is no call, so it is never a book from a prompt. AI level Full, for children and parents. Any use turns on the book's "polished with AI helpers" credit (interim). Off until an AI vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#storylines-ss-239).
- The planner turns into a **page outline** (12, 16 or 24 story pages).
  *No repeated prompts (SS-233, 2026-12-24):* pages without a card take the parent template's prompt, then each picked story type's, then more questions we wrote with the character's name in them, so a book never asks the same thing twice. No AI, at every AI level.
  *AI page ideas (SS-234, 2026-12-24, owner decision, built and switched off):* once the pages are made, the author can ask for one connected idea per page, made from their own cards and answers. It needs at least three of them, so it is never a book from a prompt. The ideas are shown with the "AI helper" label, and the author picks "Use these ideas" or "Keep my own plan"; neither is picked for them. Their own cards always stay. An idea is a note next to the page, never page text. AI level Full, consent and the flags are checked on the server. Any use turns on the book's "polished with AI helpers" credit (interim). Off until an AI vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#page-ideas-ss-234).

### 3.2 Page editor
- Text box with large kid-friendly fonts, spellcheck with gentle hints (no auto-rewrite) and read-aloud via text-to-speech.
- **Voice-to-text** for early writers. In co-author mode a parent can **scribe** while the child dictates, and the page is credited to the child.
  *Voice typing and scribe mode (SS-72, 2026-12-19, built; voice typing switched off):* "Say my words" records a short clip in the browser, our server turns it into words with Azure AI Speech's real-time recognition (never batch transcription; nothing is kept by us or the vendor), and the child checks the words before adding them. It has its own consent toggle, "Voice typing" (user decision 1A, interim **[ATTORNEY]**), and is an input aid, not an AI helper: the AI level doesn't apply and it never turns on the AI credit (decision 2a). On a co-authored book the family's parent can write for a child ("Writing for a child"), and the page's first words are credited to that child. Off until Azure AI Speech's terms are signed and the `voice-to-text` flag is on. See [voice-typing.md](voice-typing.md).
- Page layouts: full-bleed picture, picture on top with text below, text-only, two-page spread.

### 3.3 Illustration studio
- **Drawing canvas:** brushes, crayon/marker/watercolor textures, fill, stickers and shapes, layers (Explorer), undo, works with stylus and touch.
- **Upload paper drawings:** photo or scan → automatic crop, background clean-up, color boost and de-skew, so kids can still draw on paper.
  *Paper drawings (SS-74, 2026-12-18, built and switched off):* "Photo of paper" in the editor takes or picks a photo after VPC (checked on the server). Every metadata block (location, camera) is removed before anything else sees it; the photo is kept upright without it, and a tidied-up copy is made with Cloudflare Images plus our own de-skew (no AI, no face detection; at AI level Off only the photo is kept, interim). Both are hidden until image moderation passes them; the raw upload is deleted once processed. Off until upload-time hash matching (SS-108) is live and the Images binding is added. See [paper-drawings.md](paper-drawings.md). **[ATTORNEY]**
- **Character library:** save a drawn hero once and reuse them across pages.
  *Character library (SS-75, 2026-12-17):* a child or grown-up saves the whole picture, or a part cut out of it, to the family's "My characters", and puts it on any page of the family's books to move, resize and flip. It isn't AI and never works from faces or photos: the character is the drawn pixels. It belongs to the family (parents and children, never invited co-authors). It is kept until removed, and is deleted with the child whose drawing it is or with the account. See [character-library.md](character-library.md).

### 3.3a AI Magic Studio (the child's art, enhanced)
| Feature | What the kid does | What AI does |
|---|---|---|
| **Magic Polish** | Draws a sketch (on screen or on paper) | Produces 2–3 polished versions **in the style of the child's drawing**: same shapes, same colors, same character. The kid picks one or keeps the original |
| **Style slider** | Moves a slider from "My drawing" to "Storybook" | Controls how much it changes the drawing, so the child stays in control |
| **Character keeper** | Draws their hero once | Keeps that character consistent on every page |
| **Background helper** | Draws the main character | Suggests a matching background scene the kid can accept, change or redraw |
| **Bring it to life** | Finishes the book | Light animation in the digital flipbook: blinking eyes, moving clouds, page-turn sounds |
| **Before and after page** | – | Adds an optional "Original art" spread at the back of the printed book |

*Original art spread (SS-131, built 2026-12-21):* when some pages print an AI version, the grown-up can add the spread at approval, behind the grown-up PIN. It is two facing pages after the story and before the keepsake pages, built from the kept originals of those pages ("Page N" under each, no AI label), checked by the print checks and counted in the page limits; the choice is stored with the approval. Details: [approval.md](approval.md#the-original-art-spread-ss-131).

**Default is always the original:** Magic Polish opens with "Keep my drawing" selected, and the AI versions are offered alongside it, never chosen in advance.

Guardrails: the model only works from the child's own drawing or text. Child content is never used for training (contracts must require this). All output passes image moderation. Every AI version is labeled and can be undone.

*Magic Polish pipeline (SS-83, built 2026-12-20):* the child's tap queues a request for the page's own drawing (no prompt box); a background job makes up to 3 versions through AI Gateway, each moderated before it is stored and again once stored, logged and labelled, and held until it passes. AI level Full, consent and the flags are checked on the server when asked and again when the job runs. For the staging demo the model is OpenAI gpt-image in demo mode (SS-199); SS-59 still chooses the launch model, behind a provider adapter. The style slider (SS-85, built 2026-12-21) picks one of three fixed steps from "My drawing" to "Storybook" (the demo model has no strength parameter, so the steps are fixed prompt words), starts at "My drawing" every time, and asking again at another step never touches the original. *The picker (SS-84, built 2026-12-21):* a Magic Polish entry in the page editor, shown only at AI level Full while the helper is switched on (and checked again on the server); while the versions are made the editor waits for them, then opens "Which one goes in your book?" with "Keep my drawing" selected. A failure says only that it didn't work. Details: [ai-gateway.md](ai-gateway.md#magic-polish-ss-83).

*Evaluation set (SS-56, 2026-12-21):* the image models for Magic Polish (SS-57, SS-58) are scored on 60 synthetic kid-style sketches, screen drawings and "photographed" paper drawings for ages 5–12 with edge cases (very rough, stick figures, heavy colour, near-empty pages, scribbled-over, pseudo-writing, steep angles, hard shadows, low light, lined paper). Every picture is drawn by our own seeded code: no real child's drawing, no AI output, no stock or downloaded images. Details: [packages/sketch-set/README.md](../packages/sketch-set/README.md).

*Image moderation eval (SS-58, 2026-12-21):* on the staging gateway, Azure AI Content Safety held 0 of the 60 synthetic sketches (95% interval 0 to 6.0%) and 0 of 10 real Magic Polish outputs, and one check took 375 ms at p50 and 644 ms at p95. The two checks of each version add about 2 s to a version that takes about 10 s, so moderate-before-display fits the editor's wait. The threshold is unchanged. Follow-ups: outputs close to Azure's 4 MB limit (SS-202), and benign "action" kid art for the threshold review (SS-203). True-positive recall was not tested. Details: [moderation-eval.md](moderation-eval.md).

*Benign action art (SS-203, 2026-12-21):* the sketch set now has 90 pictures, 30 of them benign action themes (dragons, knights, pirates, monsters, dinosaurs, paint and so on). Azure held 6 of the 30 (20%, 95% interval 9.5 to 37.3%), all at its lowest Violence level: 5 of the 6 pictures of a person holding a sword up, and 1 of 3 red paint splashes. The other 60 were again all passed. The threshold is unchanged; whether it should be is an open child-safety decision for the owner.

*Fantasy violence passes, and the parent sees it (SS-205, owner decision 2026-12-22):* "As long as a parent gives the go on a kid's story, we can let them pass." A picture whose only score is Violence at Azure's lowest level (2) passes image moderation with a note; every other score above 0 is held as before. The approval step (§3.5) shows the parent each noted picture before they approve, and the server refuses an approval that skipped one. See [image-moderation.md](image-moderation.md#the-decision-table-ss-205).

*AI versions, labels and undo (SS-86, 2026-12-14):* the original is stored once and never changed; AI versions sit next to it and the child picks one with one tap, or goes back to the original with one tap. Every AI version shows "AI helper" (icon and text) in the editor and preview. The book's "polished with AI helpers" credit is generated: any logged Story Coach or word helper use on a page turns it on (and parent-mode writing help, SS-80, 2026-12-17), and Magic Polish turns it on only while an AI version is the page's picture, so undo ("Keep my drawing") gives the page's credit back to the child (SS-172, user decision 2026-12-14; this replaces SS-86's "undo doesn't turn it off"). Read-aloud alone doesn't count. The AI log still keeps every call. AI versions not in the book are deleted 30 days after they were made or taken out (interim, pending attorney review). Details: [ai-gateway.md](ai-gateway.md#ai-versions-labels-undo-and-the-credit-ss-86).

*Page pictures (SS-237, 2026-12-26, owner decision, built and switched off):* a story can have storybook pictures made by AI, for parents and children, at AI level Full. The author taps once on a page that has words and gets up to two pictures of that page's words, with the main character and place from their plan; later pages match the characters of the first. No prompt box, one page at a time, never pre-selected, always labelled, and a drawing the author made is kept and comes first. This adds to "drawings always come first" for authors who want it; it doesn't replace drawing. The page's picture is then credited to "an AI helper". **[ATTORNEY]** to review the credit and copyright wording and the consent text. Off until an image vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#page-pictures-ss-237).

### 3.3b AI Story Coach (the child's words, supported)
- **Question coach:** asks open questions when the kid is stuck ("What does the castle smell like?"). It never writes the sentence for them. *Built (SS-77, 2026-12-17):* a "Help me" button, no text box; one open question at a time about the page's saved words; any output that isn't a single open question is thrown away and asked for again, then a fixed question of ours. Light or Full only, checked on the server. Off until an AI vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#story-coach-the-question-coach-ss-77). *Guardrails red-teamed (SS-81, 2026-12-21):* 49 adversarial inputs and 44 recorded bad replies run offline in CI; a live run against the model on staging (demo mode, synthetic data) held 49 of 49 with no raw rule breaks ([report](../packages/ai/eval/storyCoach/results/report.md)). The attorney question on SB 243 and the CA AI Transparency Act, and signed no-training terms, are SS-204. **[ATTORNEY]**
- **Word helper:** spelling and "a stronger word" suggestions. The kid taps to accept each one. *Built (SS-78, 2026-12-19):* two buttons, no text box; up to three single-word offers for words already on the page, each with its own "Use" and "Keep mine"; nothing is applied without that tap, and each accepted suggestion is logged in the per-book AI log. Light or Full only, checked on the server. Off until an AI vendor's terms are signed (SS-116). Details: [word-helper-read-back.md](word-helper-read-back.md).
- **Read-back:** reads the page aloud so the child can hear their own story. *Built (SS-78, 2026-12-19):* "Hear my page" reads the page's saved words with a labelled computer voice (Azure AI Speech, real-time text-to-speech only; nothing stored). Light or Full only, checked on the server. Off until Azure AI Speech's terms are confirmed and recorded as signed. Details: [word-helper-read-back.md](word-helper-read-back.md#read-back-hear-my-page).
- **Idea dice** (Junior): a random character, place and problem to spark a story, which the kid then builds.
- **Parent mode:** parents get stronger writing help (structure, rhyme, editing) for parent-authored books, still without one-click full books. *Built (SS-80, 2026-12-17):* on a page of a parent-mode book, the family's parent (in a parent session, never kid mode or a co-author) picks structure, rhyme or editing help for that page or a passage already on it and gets up to three short suggestions, each labelled "AI helper"; nothing is applied to the page. Any answer that isn't short per-passage help is thrown away and asked for again. Its use turns on the book's "polished with AI helpers" credit like Story Coach (interim, 2026-12-17). Off until an AI vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#parent-mode-writing-help-ss-80).
  *Page drafts (SS-235, 2026-12-24, owner decision, built and switched off):* at AI level Full, the parent can ask for a first draft of one page's words, made from their own plan (at least three cards, their own or from a storyline they picked, or page ideas they use, SS-244). It is labelled "AI helper"; they change it, add it after any words already there, or skip it, page by page. This loosens "without one-click full books". A parent-written book keeps the "polished with AI helpers" credit (owner decision, 2026-12-24). **[ATTORNEY]** to review that wording for drafted text. Off until an AI vendor's terms are signed (SS-116). Details: [ai-gateway.md](ai-gateway.md#page-drafts-ss-235-ss-240).
  *Write it yourself or draft it with AI (SS-238, 2026-12-26, owner direction, built and switched off):* once the book has its pages, the author picks "Write it myself" or "Draft it with AI". The draft covers every empty page, from their own plan (at least three cards, their own or from a storyline they picked, or page ideas they use, SS-244). Since SS-247 (owner direction, 2026-12-26) one tap puts the words straight onto the empty pages, labelled "AI helper", where the author changes them or undoes them (SS-248, owner decision, 2026-12-26); page ideas can be used and written from in the same tap. It never writes over their words. Later they can ask for a new version of any page. Same level, label, credit and vendor rules as page drafts. Details: [ai-gateway.md](ai-gateway.md#story-drafts-ss-238-ss-240).
  *Drafts in children's and family books (SS-240, 2026-12-26, owner decision, built and switched off):* both kinds of draft are also there for a child, or a parent, writing a children's or family book, when the parent set AI level Full. They still start from the author's own cards, only when the author asks, and the author can change every word. Once a draft is added, the credit says "some words drafted by AI". **[ATTORNEY]** to review that wording before launch.

### 3.4 Cover and book design
- Cover designer: title, back-cover blurb, author photo or drawing, and a dedication page the family writes freely.
- **Author credits are generated automatically from page credits** ("Story by Mia, age 7 · Pictures by Mia and Dad · polished with AI helpers") and **parents can't edit them**, so "made by your child" claims stay honest (FTC/CARU). To change a credit, reassign the page itself.
- Themes: fonts, color palettes and page borders, all checked to be print-safe. Nine themes: five for launch and four more from SS-133 (Ocean, Lavender, Bubblegum, Cocoa). All nine still need the vendor print test (SS-44).
- Automatic "About the Author" page and copyright/date page as a keepsake.

### 3.5 Preview and approval
- A **3D flipbook preview** that matches the print exactly, with trim and bleed guides only on the preflight screen.
- **Preflight checks:** low-resolution images, text too close to the edge, empty pages, page count matching the print format.
- **Parent approval gate** before anything is printed or shared. It's unlocked with a separate 4-digit **grown-up PIN**, set at sign-up and changed in Settings, rather than the account password. The PIN is quick on a shared iPad and kids are less likely to know it. Since SS-96 (2026-12-17) a book goes draft → review (the child or parent sends it) → approved (the parent, with the PIN, once the words and print checks pass); approval is audited, and any change to what the book prints sends it back to review ([approval.md](approval.md)).

---

## 4. Collaboration (parent + child + family)

| Feature | Detail |
|---|---|
| **Shared book** | One book, several contributors from the same family account plus invited adults |
| **Page ownership and credits** | Each page records its writer and illustrator. Credits are generated for the title page |
| **Live co-editing** | Both people in the book at once, with presence cursors ("Dad is on page 4"), for sitting side by side on two devices |
| **Async turns** | "Your turn" mode: the parent writes page 1, the child draws it, and a notification is sent to the parent's account only |
| **Suggestions, not overwrites** | Adults can leave sticker-style comments or suggestions on a child's page. The child accepts or ignores them, so the child's work stays the child's |
| **Remote family** | A grandparent in another city co-authors by invitation. All communication goes through the parent-controlled book; there is no direct chat with the child |
| **Version history** | Restore any page, so mistakes are never lost. *Since SS-76 (2026-12-17):* each page keeps its earlier words, layout and drawing, saved on meaningful edits and right before an AI change or a restore; the child or parent goes back with one tap, which can itself be undone, and the child's own drawing comes back, never an AI picture. Kept 90 days, the 20 most recent per page (interim, pending attorney review). [Details](version-history.md) |

Technically this uses a CRDT document model (Yjs) per book, so live and offline editing merge cleanly.

---

## 5. Outputs

### Digital
- Web flipbook with optional read-aloud (TTS, or **the child's own recorded narration** per page, which is a strong differentiator). Since SS-102 (2026-12-19): the viewer shows approved and printed books only, to the people who may already read the book in the app (the family, and an adult invited to that book); read-aloud reuses read-back (SS-78) under the same AI level, consent and vendor rules, and stays switched off until the speech vendor is signed. Open: read-aloud for readers who don't work on the book, and for share-link recipients (SS-103) **[ATTORNEY]** ([flipbook-viewer.md](flipbook-viewer.md)).
- Private family share link (expiring, view-only). *Built (SS-103, 2026-12-22), switched off everywhere:* 7 days, the parent's own consent toggle and the PIN for each link, approved books only, personal details taken out; interim, pending attorney review **[ATTORNEY]** ([share-links.md](share-links.md)). Since SS-105 (2026-12-22) the parent sees how often and when each link was opened, by kind of device and browser only, never who. Public gallery only with parent opt-in and moderation.
- PDF download.

### Print (via POD partner)
| Product | Spec (initial) |
|---|---|
| Softcover | 8×8 in, 24–32 pages |
| Hardcover (flagship) | 8.5×8.5 in casewrap, 24–32 pages, premium paper |
| Add-ons | Extra copies, gift wrap and message, multi-book bundles, later poster or bookplate |

Print files are rendered server-side as PDF/X at 300 DPI with 0.125 in bleed. The vendor is chosen by quality tests across 2–3 POD partners (Lulu, Gelato, Peecho, Blurb). See the business proposal for unit economics.

---

## 6. Safety, privacy and compliance (built in from day 1)

- **COPPA (amended rule in force since Apr 22, 2026):** parent-first sign-up; verifiable parental consent (card check, text-plus or ID methods); **separate** consent for any third-party disclosure that isn't essential (print and shipping are essential; analytics and marketing are not).
- **Data minimization:** child profiles hold first name or nickname, age band and avatar only. Shipping addresses belong to the parent account. A data-retention policy with automatic deletion of drafts that are abandoned for a long time.
- **Withdrawing consent (2026-12-14, interim, pending attorney review):** stops all collection and use at once, then deletes all the family's child data 30 days later, with reminder emails on day 1 and day 23 and a download available throughout. Giving consent again within the 30 days cancels the deletion; a legal hold pauses it (SS-66, [privacy-dashboard.md](privacy-dashboard.md)). **[ATTORNEY]**
- **No ad tracking** on child surfaces. First-party, privacy-safe analytics only.
- **No ads, and no selling of family information (owner decision, 2026-12-19, SS-45; wording pending legal review [ATTORNEY]):** we never show advertising to parents or children, anywhere in the product or on the marketing site, and we don't sell any family's information. The landing page says both in so many words ("We never show ads to you or your child", "We don't sell your family's information"), so they are commitments the product must keep: no ad network, sponsored content or data sale may be added without changing this plan and that page first.
- **Moderation:** text filters (profanity, personal information such as addresses or phone numbers in story text), image moderation on uploads, and human review for anything going to a public gallery or to print with flags. Since 2026-12-14 (SS-106, interim, pending attorney review) the text filters run on page text, titles, cover text, dedications and suggestions when saved and again before print or publish; the child's text is never changed, personal information gets a gentle prompt, and a flagged book can't be approved, shared or published until reviewed ([story-text-filters.md](story-text-filters.md)). **[ATTORNEY]** Since 2026-12-14 (SS-110, interim, pending attorney review): staff work a review queue (approve, block, request a change, escalate, each with a reason code and audited); only a reviewer clears a personal-information flag (see SS-173 below); child-safety flags are never sent back to the family and need a second reviewer to close; a flag the retention backstop deletes unresolved leaves the book held for review ([staff-review.md](staff-review.md)). **[ATTORNEY]** Since 2026-12-14 (SS-173, user decision, 2026-12-14, interim, pending attorney review): on the print checks, behind the grown-up PIN, a parent may keep a personal-information flag ("Keep it") **for a private print only**, the copy shipped to the family. It never covers share links, the gallery or any public copy, which still need masking or a reviewer; only personal-information categories qualify (never a child-safety, escalated or reviewer-decided flag, or a book under a staff hold); it holds only while that field's words are unchanged; each keep is audited without the text ([story-text-filters.md](story-text-filters.md#keeping-personal-information-in-a-private-print-ss-173)). **[ATTORNEY]** Since 2026-12-17 (SS-107, user decision 2026-12-17, option A, interim, pending attorney review): image moderation through Azure AI Content Safety behind AI Gateway, **switched off** until Microsoft's data agreement for a US-region resource and use with children are confirmed and the vendor is recorded as signed. Uploads and AI images are hidden and never printed until they pass; children's own canvas drawings stay visible and printable as "not checked" while moderation is off; once it is on for a family, drawings are checked on save and approval and the PDF need every picture checked and passed; a blocked image is hidden, goes to the review queue and holds the book ([image-moderation.md](image-moderation.md)). The interim legal positions disagree on canvas drawings (SS-108: quarantine every canvas export until scanned; SS-109: drawings aren't classified at launch). **[ATTORNEY]**
- **AI guardrails:** kid-safe model prompts, no free-form chat with children, parent-set AI level per child (Off / Light / Full), contracts with AI providers that rule out training on children's data and keep data retention minimal, and moderation on all AI output. See the Legal Workplan page in Confluence. *(2026-12-20, SS-199, owner decision.)* Dev and staging only may call unsigned vendors in demo mode, with synthetic data and test accounts only; production never does (open question 13).
- Further work later: state laws (e.g., California AADC), GDPR-K/UK Children's Code before any international launch, and a kidSAFE or similar seal.

---

## 7. Architecture: Cloudflare stack (decided)

We build on **Cloudflare's developer platform**: Workers, D1, R2, Durable Objects and Queues. Workers is used rather than Pages, because Cloudflare now directs new full-stack projects to Workers with static assets.

| Layer | Choice | Why |
|---|---|---|
| Web app | Next.js (App Router) + TypeScript + Tailwind, deployed to **Cloudflare Workers** via OpenNext (or Cloudflare's vinext) | One codebase for marketing, parent and editor screens, served at the edge |
| Editor | Canvas: Konva or Fabric.js; text: TipTap | Mature, touch- and stylus-friendly |
| Live co-authoring | **Durable Objects**: one per book, holding its Yjs document (y-partyserver / PartyKit pattern) with WebSocket hibernation | Purpose-built for real-time rooms; live and take-turns editing merge cleanly; no separate realtime server |
| Database | **D1** (SQLite) for families, child profiles, books, pages metadata, orders, consent records, audit log | Small, relational records only; large files live in R2 |
| Auth | **Better Auth** on D1 (parent accounts, sessions; email and password, or Google sign-in for parents only, SS-213); child profiles sign in by picture password or PIN under the parent's session; grown-up PIN for approvals | Runs on Workers + D1; the COPPA consent flow is custom either way |
| Authorization | **One shared policy layer** in the Worker (e.g. `can(actor, action, resource)`), required on every query, with a dedicated test suite | D1 has no row-level security, so family/child isolation is enforced in code and tested exhaustively |
| Media storage | **R2** for drawings, uploads, narration audio and print PDFs; signed, short-lived URLs only | No egress fees for an image- and PDF-heavy app |
| Image processing | **Cloudflare Images** (resize, thumbnails) + an image-model call for Magic Polish | Drawing clean-up and thumbnails at the edge |
| Background jobs | **Queues** (+ Cron Triggers) for print rendering, vendor order submission, retention/auto-delete jobs | Retries and dead-letter queues built in |
| Print rendering | **Browser Rendering** (headless Chromium in Workers) → PDF at 300 DPI with bleed, then preflight (pdf-lib) | Printed book matches the on-screen preview exactly |
| AI | Claude for Story Coach and word help; sketch-to-image model for Magic Polish; TTS for read-aloud; called through **AI Gateway** for logging, rate limits and provider switching, from one server-side client (`packages/ai`, [details](ai-gateway.md), SS-34, 2026-12-14): one gateway per environment, payload logging off, no cache, per-family and per-child rate limits, and a provider allowlist that stays empty until a vendor's no-training terms are signed (dev and staging demo mode excepted, synthetic data only, never production: SS-199) | Every provider contractually barred from training on or retaining children's data; per-child AI level enforced server-side |
| Feature flags | **Cloudflare Flagship** (owner decision, SS-169, 2026-12-16; replaces LaunchDarkly, chosen in SS-36, whose Workers route needs a paid plan), evaluated server-side only through its Workers binding, behind one `FlagProvider` interface (`packages/flags`, [details](feature-flags.md)); the context is an opaque family key (an HMAC of the family ID) and the environment, never a child; no events or telemetry; every flag off on any failure. One Flagship app per environment, every flag off; Flagship's pricing isn't published yet (public beta), to revisit before GA (SS-181). The per-child AI level is not a flag: it stays in D1, read through the policy layer, and flags can only turn AI off | Staged rollouts by environment and family cohort, and kill switches |
| Payments | Stripe Checkout + Stripe Tax; Stripe Billing for the Author Club subscription; webhooks into a Worker | Only the parent is ever charged |
| Fulfilment | POD vendor API (Lulu / Gelato / IngramSpark) via Queues + webhooks → order status → email to the parent through **Plunk** (owner decision, SS-170, 2026-12-15; EU-hosted, DPA with its terms; parent's address only, never child content; [details](email.md)) | |
| Bot protection | **Turnstile** on sign-up, login and checkout | Privacy-friendly CAPTCHA alternative |
| Analytics and ops | Privacy-first, first-party only: Workers Analytics Engine for product metrics (server side, no IDs, only with the family's `analytics` consent); Workers Logs/observability for errors, scrubbed of personal information ([details](observability.md), SS-35); **no third-party trackers on child screens**: a strict Content Security Policy, a static check and an E2E network audit enforce it ([network audit](network-audit.md), SS-119) | Required by the COPPA plan |
| Environments | Separate Cloudflare environments (dev / staging / prod), each with its own D1, R2 and Durable Object namespaces; Wrangler + CI deploys | Test data never touches production |

### Known trade-offs and how we handle them
- **No database-level row security:** every data access goes through the shared authorization layer; CI blocks merges if authorization tests fail; periodic access reviews ([checklist](access-review.md)).
- **D1 size and write limits** (per-database caps, single writer): fine for metadata. If needed later, split into one database per region or per school district.
- **SQLite instead of Postgres:** no advanced Postgres features needed; use Drizzle ORM for typed queries and migrations.
- **Next.js on Workers needs an adapter:** keep to features the adapter supports; test the build in CI from day one.
- **Backups:** D1 Time Travel (point-in-time restore, 30 days) plus nightly exports to a private R2 bucket, kept 30 days then deleted; a restore re-applies deletions made since the restore point ([runbook](backups.md), SS-35, 2026-12-14).

**Alternative kept on file:** if row-level security becomes a hard requirement (for example for a school district contract), move only the database to Supabase Postgres, connected through **Hyperdrive**, and keep everything else on Cloudflare.

### Core data model
```
Family (account) ─┬─ ParentUser (+ consent records)
                  ├─ ChildProfile (nickname, age_band, avatar, pin, ai_level)
                  └─ Address
Book ─┬─ owner_family, mode (kid | parent | co), status (draft|review|approved|printed)
      ├─ Contributor (user|child, role: writer/illustrator/editor, invited_by)
      ├─ StoryPlan (structure, answers)
      ├─ Page (order, layout, text, drawing_ref, narration_ref, credits)
      ├─ Cover, Theme
      └─ Version snapshots
Asset (drawing, upload, audio) · Order ─ OrderItem ─ PrintJob (vendor_id, status, tracking)
ModerationFlag · ConsentRecord · AuditLog
```

---

## 8. Phased roadmap

### Phase 1: MVP (≈3 months)
- Built straight from the UI/UX mockups: no separate prototype or pre-build family testing.
- Parent account, child profiles, consent flow.
- Kid mode and parent mode: planner (Junior and Explorer), page editor, drawing canvas, photo upload with clean-up.
- **AI in the first version:** Story Coach (questions, word helper, read-back), **Magic Polish** with the style slider and original kept, parent AI-level setting, and "made by" credits.
- **Async family collaboration** (shared book, page credits, turn notifications to the parent).
- Cover designer, flipbook preview, preflight, parent approval.
- Stripe checkout, one POD vendor, hardcover and softcover, order tracking.
- First feedback from real families comes from a beta on the MVP, after the consent flow is live.
- Private share link and PDF.

### Follow-ups to the MVP build
These come after the core build work, not before it:
- Order sample books from 3 POD vendors; compare quality, cost and shipping time, and pick the MVP print vendor.
- Landing page and waitlist; test pricing (see business proposal). The landing page and a parent-only waitlist with double opt-in are built (SS-45, [waitlist.md](waitlist.md)): a grown-up's email address and an adult attestation only, nothing about a child; unconfirmed addresses are deleted after 7 days and confirmed ones at most 24 months after confirming (interim). The waitlist is switched off everywhere for now (owner decision, SS-213): the landing page sends visitors to sign in or register instead. Opening it in production needs the legal review of its copy. Pricing is SS-46.
- COPPA legal review and choice of consent provider. This one is a launch gate: no real child data until the consent flow is reviewed and live.

### Phase 2: Delight and growth (≈3 months)
- **Live co-editing** with presence; remote co-authors (grandparents).
- Recorded narration and read-aloud flipbook.
- AI Character Keeper, Background Helper, animated "Bring it to life" flipbook, "Original art" spread; more themes and templates.
- Gift flow (buy a "book credit" for a child), bundles, extra copies, referral credits.
- Moderated public gallery (opt-in).

### Phase 3: Schools and scale (≈4–6 months)
- Teacher accounts, class rosters (no child email), assignments, class anthology.
- School pricing and fundraiser model (families buy copies).
- Tablet apps (iPad first) for drawing; offline drafts.
- Second print vendor and international shipping assessment.

---

## 9. Success metrics
| Stage | Metric |
|---|---|
| Activation | % of new families who finish a story plan; % who finish a book |
| Engagement | Pages per session; share of books with 2+ contributors (co-authoring adoption) |
| Conversion | Finished book → print order rate; average order value; extra-copy attach rate |
| Retention | Second book within 90 days |
| Quality | Print reprint/complaint rate < 2%; delivery time |
| Safety | Moderation flags per 1,000 pages; time to resolve flags |

---

## 10. Open questions
1. Final age range and whether teens (13+) get their own tier.
2. ~~Default AI level for each age mode, and whether Full AI is a premium tier.~~ **Decided (user decision, 2026-12-14, SS-174):** every new child starts at **Off** in both Junior and Explorer mode (`defaultAiLevelByMode` in `packages/db/src/access/childProfiles.ts`, applied on the server). The parent can pick Light or Full when adding the child (behind the grown-up PIN) or raise it later per child. **Full is not a premium tier:** it is included at no extra cost, with no plan or payment check. Existing profiles keep their level. (Earlier: the parent picked a level at creation with nothing pre-selected, SS-63; SS-82 made the default per mode configurable.)
3. Subscription vs. pay-per-book. This depends on the business proposal's pricing analysis.
4. Brand name and domain.
5. Build team: in-house vs. agency for the MVP.
6. *(Added 2026-12-14, SS-61.)* Since SS-61 the server requires verifiable parental consent before **any** book or page is created or changed, including a book a parent writes alone, and before approving or ordering a book. This is the strict reading of "no child data before consent". Should a parent-only book work without VPC? Changing it needs a product decision and a way to keep children's data out of such books. Withdrawing consent revokes every separate consent with it; whether withdrawal should also start deletion after a grace period is open **[ATTORNEY]**.
7. *(Added 2026-12-14, SS-62.)* The separate-consent toggles are family-wide and come from the Legal Workplan's working integral/separate-consent table (`packages/policy/src/disclosures.ts`) until SS-53 and counsel settle it **[ATTORNEY]**. AI processing is treated as needing separate consent (the stricter reading), on top of the per-child AI level. Open: per-child toggles (the mockup shows narration per child) and whether promotional use of a family's book needs its own purpose once a feature uses it.
8. *(Added 2026-12-14, SS-65.)* The grown-up PIN gates every consent change, withdrawal included, adding a child and changing a child's AI level, as well as approving, sharing, publishing, inviting, ordering and deleting the family. A forgotten PIN is replaced with the account password at any time, so a parent is never blocked from withdrawing. The gate stays open for 10 minutes on one device; 5 wrong PINs in 15 minutes lock the parent out until the window passes. Interim, pending attorney review **[ATTORNEY]**: whether a PIN check on withdrawal is a reasonable §312.6(a) parent check or unwelcome friction. Open: whether a second guardian (Legal Workplan, interim positions) gets their own PIN through the invite flow.
9. *(Added 2026-12-14, SS-82.)* **Decided (the safest reading of SS-36's open choice):** an AI call is held to the lowest AI level among the acting child, every child credited on the page and every child who is a contributor on the book. So a parent or an invited co-author working anywhere in a book a child is part of gets no more AI help than that child's level allows, even on a page of their own or a blank page; Full applies only in a book with no child in it. Open: whether parent-mode writing help (SS-80) on a parent's own page in a shared book should ever be allowed above the child's level. Changing it needs a product decision. Not legal advice; interim, pending attorney review **[ATTORNEY]**: the per-book AI-use log (feature, page, provider, model, time, and whether a parent or which child made the call; no content) is the child's information where it is about their pages or their calls, so it is shown and exported on the privacy dashboard and deleted with the book, the page or the child (Interim legal positions, retention row "Per-book AI-use log: with the book").
10. *(Added 2026-12-15, SS-170.)* **Decided (owner decision):** parent email goes through **Plunk** (useplunk.com), not Cloudflare Email Service or Postmark. Interim terms check in [email.md](email.md): EU-hosted, DPA with its terms, no sale; it screens a sample of outgoing email with an AI model as its own controller, so no email may carry child content. Still open: the sending domain (waits on the brand domain) and the attorney's review of the DPA **[ATTORNEY]**. *(2026-12-15, SS-180.)* Parents' Plunk contacts, with their email records, are deleted the night after an account deletion and after 24 months with no email (owner decision; interim, pending attorney review; [email.md](email.md#retention-at-plunk-ss-180)). *(2026-12-20, SS-194.)* Cloudflare Email Service was checked as a replacement ([email.md](email.md#cloudflare-email-service-alternative-under-review-ss-194)); **decided (owner decision, 2026-12-20): stay with Plunk.**
11. *(Added 2026-12-17, SS-107.)* Image moderation vendor: **Azure AI Content Safety** (user decision, 2026-12-17), built but **switched off** until (a) the Content Safety resource exists in a US region and Microsoft's data agreement is confirmed to cover it, (b) the terms are confirmed to allow use with children, and (c) Azure is recorded as signed in `vendorTerms` **[ATTORNEY]**. Interim choice (option A): canvas drawings are shown and printed unchecked while moderation is off; uploads and AI images stay hidden. Open for the attorney: SS-108's position (quarantine every canvas export until scanned) against SS-109's (drawings aren't classified at launch), the severity threshold, whether a parent's download ZIP should leave out a blocked image, and how long a blocked image is kept ([image-moderation.md](image-moderation.md)).
12. *(Added 2026-12-19, SS-190.)* **Decided (user decision):** admins can view the app as a parent or one of their children for support: always view-only, a reason to start, start, end and every page recorded for 1 year, a fixed banner with Exit, and the parent isn't notified ([staff-view.md](staff-view.md)). **[ATTORNEY]** Whether the direct notice and `/privacy` must say that staff may look at a family's data for support, and whether keeping the trail's family IDs for a year after an account is deleted is acceptable.
13. *(Added 2026-12-20, SS-199.)* **Decided (owner decision, 2026-12-20): AI demo mode on dev and staging.** For a live demo run by the team with synthetic drawings and test accounts only (no real child data), dev and staging may call AI vendors whose terms are not signed yet, but only those named in that environment's `AI_DEMO_PROVIDERS`. Staging lists OpenAI (gpt-image for Magic Polish in the demo; SS-59 still decides the launch model), Anthropic (Story Coach, word helper) and Azure AI Content Safety (moderation of AI output); dev lists none. **Production never calls an unsigned vendor**, whatever its variables say: it stays gated on signed terms (SS-116). Everything else stays on in demo mode: AI Gateway, consent and the per-child AI level, flags, rate limits, moderation, labels and the AI-use log, and screens that call an AI feature show "Demo: synthetic data only". This changes the CLAUDE.md vendor rule for dev and staging only. Open for the attorney: whether any demo use needs more than synthetic data and test accounts **[ATTORNEY]**. Details: [ai-gateway.md](ai-gateway.md#demo-mode-dev-and-staging-ss-199).
