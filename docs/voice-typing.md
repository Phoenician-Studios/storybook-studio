# Voice typing and scribe mode (SS-72)

Product plan §3.2: voice-to-text for early writers, and scribe mode, where a parent writes for a child on a co-authored book and the page is credited to the child. Legal Workplan §1 item 5: voice is personal information. Added 2026-12-19. Positions marked **interim** are interim, pending attorney review **[ATTORNEY]**.

**Voice typing is switched off today.** Azure AI Speech isn't signed (see [The vendor](#the-vendor-azure-ai-speech)), so no audio goes anywhere and the mic doesn't show. The code paths are built and tested with fakes. Scribe mode works now: it needs no vendor.

## Decisions (user, 2026-12-19)

| Decision | What it means |
|---|---|
| **1A: its own toggle** | Voice typing is a separate, non-integral disclosure with its own toggle, "Voice typing" (`voice_input`), never bundled with the AI helpers or narration. The direct notice gained its sentence and went to `direct-notice-2026-12-interim-17`, so families are asked again. Interim: it may be integral under the amended rule's audio-file exception (16 CFR 312.5(c)(9)), but we keep the stricter toggle **[ATTORNEY]** |
| **2a: an input aid, not an AI helper** | The per-child AI level (Off / Light / Full) and the `ai-helpers` kill switch don't apply, and voice typing is not in the AI client's feature list or the AI quota. It never turns on the "polished with AI helpers" credit: it writes the child's own words |
| **Vendor** | Azure AI Speech, real-time speech-to-text only (Jira SS-72, 2026-12-18): one Microsoft agreement with Content Safety (SS-107) |

## How it works

1. The child (or the grown-up scribing) taps **Say my words** and talks, then **Stop** (it stops by itself at 55 seconds). The browser records with plain Web Audio, in the tab's memory only, and makes a 16 kHz mono 16-bit WAV (`apps/web/lib/voice/wav.ts`). No SDK; the browser's own `SpeechRecognition` is never used (it sends audio to the browser vendor's cloud), and a guard test fails if anything uses it.
2. The clip is posted to our own server, `POST /api/pages/<pageId>/voice` (same origin only).
3. The server checks, in order, before it reads the audio: the actor from the session (`currentChild()`, else `currentParent()`); `authorizeDictation` (`page.dictate`: may write the page, VPC and the family's `voice_input` toggle); then the `voice-to-text` flag and a signed vendor for the book's family.
4. The clip (at most 60 seconds, the real-time API's limit) is counted against voice typing's own rate limit, `consumeDictationQuota`: 10 clips a minute per child and 30 per family (interim), in `voice_quota_window`, apart from the AI helpers' quota. Over it: 429, nothing sent.
5. The clip (checked as 16 kHz mono PCM WAV) goes to Azure AI Speech's real-time recognition through AI Gateway, and is dropped.
6. `recordDictation` logs every clip the vendor heard in the book's AI-use log (feature `voice_to_text`, page, provider, model, time, who), "no speech" included. If that write is refused (consent withdrawn mid-call), the answer is withheld.
7. The words come back to the panel, labelled "A computer turns your voice into words". Nothing goes on the page on its own: the child checks them and taps **Add my words** (or **Try again**). Added words go after the page's words and are saved like typed words, through the story-text filter (SS-106). They go in as an ordinary edit, so the text box's fit check (print-safe area) and the 2,000-character limit refuse words that don't fit, and the panel keeps them on screen.

The browser makes and resumes its audio context in the tap itself (Safari on iPad and iPhone otherwise records silence) and frees the mic if the panel closes while the permission prompt is open.

Every refusal gives the child one friendly "isn't available right now. You can type your words." Typing always works.

## Scribe mode

On a **co-authored** book, the family's parent (a parent session, never kid mode or an invited co-author) picks **For <child>** in "Writing for a child", then types or uses voice typing. Each save carries `scribeFor`; `updatePageText` checks it (`page.scribe`, VPC; the book's mode; the child is on the book as a writer or editor) and credits the page's first words to that child's contributor row, not to the parent.

Credits still can't be edited (CLAUDE.md): a page whose words are already credited to someone else is refused (`InvalidInputError("credit")`; the save action answers `credit`), and the panel says to reassign the page first. If someone else's first words land while the parent is scribing, the editor stops scribing, says so, and saves the parent's words as an ordinary edit. Words typed for one person are saved before the parent changes who they are writing for, and after the first words only the credited child is offered. A page already credited to the child stays theirs. The book's credit line (SS-92) then names the child, because it is generated from page credits.

## Where it is enforced

| Check | Where |
|---|---|
| VPC and the `voice_input` toggle | `page.dictate` in `decide()` (`childDataActions`, the disclosures row's `actions`); on the endpoint, the log write and the editor's `dictate` ability |
| Who may dictate | `page.dictate` = `page.write`'s rule: the page's writer or editor child, the family's parent, an invited co-author on their own page |
| Scribe mode | `page.scribe` (the family's parent, VPC) and `scribeCreditFor` in `packages/db/src/access/voiceTyping.ts` |
| Flag and vendor | `createSpeechToText` (`packages/ai/src/speech/`): no transcriber (unsigned vendor) or the flag off is `unavailable`; nothing is sent |
| Real time only | `isRealTimeSpeechPath` and `isRealTimeSpeechQuery` (`speech/azure.ts`): only `speech/recognition/conversation/cognitiveservices/v1` with `language=en-US&format=simple&profanity=masked`. The batch transcription API (`speechtotext/.../transcriptions`), Custom Speech and logging endpoints store data and are refused before any request, with tests |

## Retention: none

| Data | Kept |
|---|---|
| The audio | Never stored. In the browser tab's memory until posted; in the Worker's memory for one request. No R2 object, no D1 row, no log, no cache (AI Gateway payload logging off, cache skipped). Azure's real-time recognition keeps no audio or text |
| The words | Not stored by the endpoint. They reach the page only if the child adds them, and are then the page's words (kept like typed words) |
| The AI-use log row | Feature, page, provider, model, time, who; never content. Kept with the book (the `ai_use_log` row of the schedule) |
| The rate-limit counts | `voice_quota_window`: IDs, times and counts only; deleted nightly once the minute has ended (the `ai_rate_limits` row) |

The retention schedule has a `voice_typing` row ("Not kept"), shown in the direct notice. Logs carry outcomes and reason codes only.

## The vendor: Azure AI Speech

Microsoft's documentation says real-time speech-to-text doesn't store audio or transcripts; batch transcription does. That is not a signed agreement, so `azure-speech` is recorded **unsigned** in `vendorTerms` (all terms false, `signedOn: null`) and is enabled nowhere.

**Still open before it can be switched on:**

1. Create the Speech resource in a US region and confirm Microsoft's data agreement (DPA) covers Speech for an app used by children.
2. Confirm the terms (no training, no retention for real-time, minors permitted): Legal Workplan §2.4 and §2.8.
3. Record Azure AI Speech as signed in `vendorTerms` (a PR citing the agreement and the date).

**Then, to switch it on in an environment:**

1. In that environment's AI Gateway, create a custom provider with slug `azure-speech` and base URL the resource's speech-to-text endpoint, and store the resource key in the gateway (BYOK). Nothing about Azure goes in this repo or a Worker.
2. Add `azure-speech` to that environment's `AI_ENABLED_PROVIDERS` in `apps/web/wrangler.jsonc`.
3. Turn on the `voice-to-text` flag in that environment's Flagship app.

The browser never talks to Azure, so the child-route CSP doesn't change ([network-audit.md](network-audit.md)).

## Not designed

The mockups (Editor board) show only the **Say my words** button. The listening and check states and the "Writing for a child" panel follow the Foundations board's components and need a design pass. Kid-screen rules apply: 56 px buttons with icons and words, keyboard access, the mic state in words, colour and an icon (announced), "Hear how" read-aloud of our own instructions (on-device voice only, never the child's words).

## Tests

`packages/ai/test/speech.test.ts` (vendor gates, real-time only, the audio check, the gateway call, the flag), `packages/ai/test/no-browser-ai.test.ts` (no browser speech recognition, no vendor host or SDK), `packages/db/test/access/voiceTyping.authz.test.ts` (dictate, the log, scribe credits; allowed, denied, cross-family), the policy matrix rows for `page.dictate` and `page.scribe`, `apps/web/app/api/pages/[pageId]/voice/route.authz.test.ts`, the page action and editor page route tests, and `components/editor/VoiceTypingPanel.test.tsx`. Synthetic data only: test "audio" is a generated tone, never a voice.
