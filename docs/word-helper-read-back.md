# Word helper and read-back (SS-78)

Product plan §3.3b: the **word helper** offers spelling and "a stronger word" suggestions, and the kid taps to accept each one; **read-back** reads the page aloud so the child hears their own story. Added 2026-12-19. Positions marked **interim** are interim, pending attorney review **[ATTORNEY]**.

**Both are switched off today.** No AI vendor has signed terms: Anthropic for the word helper (SS-116), Azure AI Speech for read-back (see [The speech vendor](#the-speech-vendor-azure-ai-speech-text-to-speech)). Nothing is sent anywhere and neither control shows in the editor. The code paths are built and tested with fakes.

Both are AI helpers under the plan's "Parents decide" levels. Unlike voice typing ([voice-typing.md](voice-typing.md), ruled an input aid), the per-child AI level, the `ai-helpers` kill switch, the AI quota and the family's **AI helpers** consent (`ai_features`) all apply, on the server, on every call.

| | Word helper | Read-back |
|---|---|---|
| AI level | Light or Full (`aiFeatureSpecs.word_helper`) | Light or Full (`aiFeatureSpecs.read_aloud`) |
| Flags | `ai-helpers` and `ai-word-helper` | `ai-helpers` and `ai-read-aloud` |
| Vendor | Anthropic (Claude), unsigned | Azure AI Speech real-time text-to-speech (`azure-speech-tts`), unsigned |
| Quota | 1 unit a call | 2 units a call |
| Label | "AI helper" / "A computer helped with this." | "Computer voice" / "A computer is reading this." |
| Counts towards "polished with AI helpers" | Yes, each logged call (`aiCreditFeatures`) | No: it never changes the book |

## The word helper

1. In the editor's **Word helper** panel the child taps **Check my spelling** or **Find a stronger word**. There is no text box and nothing to type: the request is the page and the kind of help, nothing else.
2. `askWordHelperAction` (`apps/web/lib/wordHelper/actions.ts`): the actor from the session; `getAiLevelForPage` (`aiAccess.read`: may change the page, VPC, `ai_features`); Off stops here. The words are the page's saved words, read on the server (the panel flushes unsaved words first), so every call starts from the child's own words.
3. `askWordHelper` (`packages/ai/src/wordHelper/`): the words are checked locally first, by the same check as Story Coach (`shouldStandDown`: personal details, a possible sign of harm, or since SS-210 wording that may be a secret kept with an adult or a sign of feeling hopeless: no call, and the panel only says it isn't available). Each call goes through the one AI client: level, flags, quota, moderation, the AI-use log (feature `word_helper`).
4. Every answer must pass `checkWordSuggestions`: at most three lines, each `their word => one word`; their word must be on the page exactly as written; the suggestion is one word of letters; for spelling it must read as the same word spelled another way (`looksLikeRespelling`: "nite" and "night", "iz" and "is", and since SS-209 words with the same consonant sounds, "laff" and "laugh"; never "cat" and "dog"; a pair that isn't one, or that only changes capitals (except "i" to "I"), is dropped and the other offers stay). A sentence, a rewrite or anything else is thrown away and asked for again (2 calls at most), then our own fixed line is shown ("No word ideas this time. Your own words are ready to use!").
5. The panel shows each offer with the AI label and its own **Use "…"** and **Keep mine**. **Nothing is applied automatically.** Offers are never pre-selected, and one tap accepts one word only.
6. On **Use**: `acceptWordSuggestionAction` logs the tap first (`recordWordHelperAccepted`, below); only when that says ok does the editor swap that one word (`swapPageWord`: the first place it stands as a whole word), as an ordinary edit. So the fit-to-box guard and the 2,000-character limit can refuse it, undo takes it back, and the autosave sends it through the story-text filter (SS-106) like typed words. If the log is refused (consent withdrawn, signed out), the word isn't changed.

No open chat, no persona, no memory: each call carries the fixed instructions and this page's words in one turn, and nothing is kept between taps.

The editor's own spelling hints (SS-71: the on-device dictionary, underlines and the "Spelling hints" pop-over) are a separate thing. They aren't AI, work at every AI level, and aren't logged here.

### Accepted suggestions in the per-book AI log

`recordWordHelperAccepted` (`packages/db/src/access/aiUse.ts`, authorized as `aiUse.record`) writes one `ai_use_log` row per accepted suggestion: feature `word_helper_accepted`, the page, the provider and model that made the suggestion, the time and who (a parent, or which child). Never the words.

- It can only follow a real suggestion: the same person must have a `word_helper` call logged on that page in the last 30 minutes, and no more acceptances than those calls could have offered (three each). Otherwise `InvalidInputError("suggestion")` and nothing is written. The provider and model are copied from that call, never taken from the request.
- `recordAiUse` refuses the `word_helper_accepted` feature, so only this function writes such rows.
- The tap is logged before the word is swapped. If the swap then can't happen (the word was edited away meanwhile, or the new word doesn't fit), the log has a row for a word that didn't change; the log over-reports AI use in that rare case, never under-reports it.
- The row isn't a credit feature itself: the `word_helper` call already is. Migration 0034 widens the `ai_use_log` feature check (a table rebuild) and recreates the book-credit triggers.
- Shown and exported on the privacy dashboard as "Word helper suggestion used"; deleted with the page, the book, the child or the family, like every AI-use row.

## Read-back ("Hear my page")

1. The child taps **Hear my page**. The browser posts to our own server, `POST /api/pages/<pageId>/read-back`, same origin only, with **no body**: the words are never taken from the request.
2. The endpoint (`apps/web/app/api/pages/[pageId]/read-back/route.ts`): the actor from the session; `getAiLevelForPage`; Off stops here; then the page's saved words, read on the server.
3. `readPageAloud` (`packages/ai/src/readAloud/`): the words are checked locally with the bar AI output is held to (a finding at any severity: personal details, or any word-list word). If they don't pass, read-back quietly stands down and nothing is sent: the child's personal details never go to the speech vendor.
4. The call goes through the one AI client: level (Light or Full), flags, a signed speech vendor, quota. The body is our fixed SSML around exactly those words, every markup character escaped. The client refuses a read-back request whose SSML isn't exactly `readAloudSsml(childInput.text)` or whose path isn't the real-time one, so the voice can only ever say the page's own checked words.
5. **Moderation.** The audio says what the words say, so the words are what is checked: `createOutputModerator` runs the same text moderator on the words the call started from and withholds the audio unless they pass. Withheld audio files no moderation flag: the words are the child's own, and the story-text filter already covers them when they are saved. Any other audio output is withheld. *(Interim: checking the transcript rather than the sound is our reading of "moderate all AI output" for text-to-speech with a stock voice.)*
6. The client logs the call in the book's AI-use log (feature `read_aloud`, provider, model, time, who). If that write is refused, the audio is withheld.
7. The audio comes back as `audio/mpeg` with `no-store`. The button plays it once from a `blob:` URL in the tab's memory and throws it away when it ends or the child taps **Stop**.

The web flipbook viewer (SS-102) uses this same endpoint for "Hear page N" on an approved book, with the same checks and nothing stored ([flipbook-viewer.md](flipbook-viewer.md#read-aloud-hear-page-n)).

Every refusal gives the child one friendly "The voice isn't available right now. You can read your page out loud!"

### Retention: none

| Data | Kept |
|---|---|
| The audio | Never stored. In the Worker's memory for one request, then in the browser tab's memory until it has played. No R2 object, no D1 row, no log, no cache (AI Gateway payload logging off, cache skipped; the response is `no-store`) |
| The words sent | Not stored by the endpoint or the gateway. They are the page's saved words, kept as the page |
| The AI-use log row | Feature, page, provider, model, time, who; never content. Kept with the book |

### The speech vendor: Azure AI Speech text-to-speech

The user's choice (Jira SS-78, 2026-12-18): Azure AI Speech, the same Microsoft resource and agreement as voice typing. It is recorded **unsigned** in `vendorTerms` as `azure-speech-tts` (all terms false, `signedOn: null`) and enabled nowhere. It is its own entry, apart from `azure-speech` (speech-to-text), because it is a different use (text goes out, audio comes back) at a different address: signing or allowlisting one doesn't switch the other on.

**Real-time synthesis only.** The adapter calls one path, `cognitiveservices/v1` on the resource's text-to-speech endpoint, with a stock neural voice (`en-US-JennyNeural`) and MP3 output. `isRealTimeSynthesisPath` and the AI client refuse anything else before a request is made, with tests: the batch synthesis API (`texttospeech/batchsyntheses`), the Long Audio API and custom or cloned voices keep text or audio at the vendor and are never used. No voice cloning, ever.

**Still open before it can be switched on (the user's steps):**

1. Create the Speech resource in a US region and confirm Microsoft's data agreement (DPA) covers Speech for an app used by children.
2. Confirm the terms for real-time text-to-speech: no training on the text, no retention of the text or the audio, minors permitted (Legal Workplan §2.4 and §2.8). Microsoft's documentation describes real-time synthesis as not storing either; that is not a signed agreement.
3. Record `azure-speech-tts` as signed in `vendorTerms` (a PR citing the agreement and the date).

**Then, to switch it on in an environment:**

1. In that environment's AI Gateway, create a custom provider with slug `azure-speech-tts` and base URL the resource's text-to-speech endpoint, and store the resource key in the gateway (BYOK). Nothing about Azure goes in this repo or a Worker. Check one call end to end there: the gateway must pass the `X-Microsoft-OutputFormat` and `User-Agent` headers through.
2. Add `azure-speech-tts` to that environment's `AI_ENABLED_PROVIDERS` in `apps/web/wrangler.jsonc`.
3. Turn on `ai-helpers` and `ai-read-aloud` in that environment's Flagship app.

The word helper turns on with Anthropic ([ai-gateway.md](ai-gateway.md#enabling-the-first-provider)) and the `ai-helpers` and `ai-word-helper` flags, with no code change.

The browser never talks to Azure or any AI vendor, so the child-route CSP doesn't change ([network-audit.md](network-audit.md)).

## Consent

Both run under the family's **AI helpers** toggle (`ai_features`), which the policy requires for `aiAccess.read`, `aiQuota.consume` and `aiUse.record`. Its recipient and notice sentence already name "language, image and text-to-speech models", and its summary names read-back, so no notice text or toggle changed and the notice version is the same. *(Open: the notice names AI providers by category, not by company. Whether to name Microsoft and Anthropic is counsel's call.)*

## Where it is enforced

| Check | Where |
|---|---|
| VPC, `ai_features`, may change the page | `aiAccess.read`, `aiQuota.consume`, `aiUse.record` in `decide()`; on the action, the endpoint, the quota, both log writes |
| AI level Off / Light / Full | The action and the endpoint (Off makes no client), then the AI client on every call (`aiLevelAllows`) |
| Flags and signed vendor | `createAiAccessCheck` and `isProviderEnabled` in the AI client. `aiHelperOpen` only hides the controls |
| A staff view (SS-190) | No new policy action: `aiAccess.read` and `aiUse.record` aren't in `staffViewActions`, so both helpers and the acceptance log are refused `view_only` |
| Suggestions only, one word each | `checkWordSuggestions`; the panel's per-offer tap; `swapPageWord` is called from that tap only |
| Real-time speech only, our SSML only | `isRealTimeSynthesisPath`, `readAloudSsml` and the client's check |

## Not designed

The Editor board shows the word helper as a pop-over on one underlined word ("Storybooks usually spell it **night**", **Use "night"** / **Keep mine**, a "Hear both words" button) and **Hear my page** in the top bar. Built from the Foundations board's components and in need of a design pass:

- The word helper is a panel beside Story Coach with two buttons and a list of offers, not a pop-over on the word: the request must carry no word chosen in the browser, and the pop-over on an underlined word is already the on-device spelling hint. Each offer keeps the board's wording, buttons and "Hear it".
- The "stronger word" offers, the "kept", "changed", "no ideas" and "not available" states.
- **Hear my page** sits above the page (the editor has no top bar yet), with its loading, playing ("Stop") and unavailable states and the "Computer voice" label.

Kid-screen rules apply: 52–56 px buttons with icons and words, keyboard access, states in words and announced (`aria-live`), "Hear it" read-aloud of each offer (on-device voice only).

## Tests

`packages/ai/test/wordHelper.test.ts` (the suggestion check, the request, retries and fallback, level and refusals), `packages/ai/test/readAloud.test.ts` (vendor gates, real-time only, SSML, the answer, level, flags and quota, moderation of the spoken words, `aiHelperOpen`), `packages/db/test/access/aiUse.authz.test.ts` (the acceptance log: allowed, denied, cross-family, staff view, no suggestion behind the tap), `apps/web/lib/wordHelper/actions.authz.test.ts`, `apps/web/app/api/pages/[pageId]/read-back/route.authz.test.ts`, the page editor tests for the word swap, and `WordHelperPanel.test.tsx` and `ReadBackButton.test.tsx`. Synthetic data only: test "audio" is a few bytes shaped like an MP3 frame, never a voice.
