# AI Gateway and the AI client

Set up with Jira **SS-34** (2026-12-14). Every AI provider call goes through one server-side client, `packages/ai`, and through a Cloudflare AI Gateway per environment. Nothing calls an AI provider from the browser. No provider is enabled with signed terms yet (SS-116). Since SS-199 (owner decision, 2026-12-20) dev and staging can run a **demo mode** with unsigned vendors and synthetic data only; production never does ([below](#demo-mode-dev-and-staging-ss-199)).

## The gateways

| | dev | staging | production |
|---|---|---|---|
| Gateway | `storybook-studio-dev` | `storybook-studio-staging` | `storybook-studio-production` |
| `AI_GATEWAY_ID` var | same as the gateway | same | same |

All three have the same settings, created through the Cloudflare API on 2026-12-14:

| Setting | Value | Why |
|---|---|---|
| Authentication | On | Only our Workers, with the `AI_GATEWAY_TOKEN` secret, can use the gateway |
| BYOK only | On | Provider keys live in the gateway. Requests can't fall back to Unified Billing |
| Multi-provider routing | Off | A model is only served by the provider we chose |
| Zero data retention routing (`zdr`) | On | Prefer zero-retention routes where the gateway offers them |
| Logs | Metadata only, at most 10,000 entries, oldest deleted first | See "Logs" below |
| Logpush | Off | No log export |
| Cache | Off (TTL 0), and every request sends `cf-aig-skip-cache: true` | Child content is never stored in a cache |
| Gateway rate limit | 300 requests a minute, sliding | A hard backstop above the per-family and per-child limits |
| Guardrails, DLP | Off | Both would send content to more processors; moderation is ours (SS-83) |

Never turn on Unified Billing, guardrails or Workers AI routing without asking: they bill, or send child content to another processor.

## Logs (interim, pending attorney review)

The interim retention schedule (SS-115) says: AI Gateway payload logging **off**, metadata kept 30 days.

- Every request sends `cf-aig-collect-log-payload: false`, so the gateway logs model, provider, status, tokens and duration, never prompts or outputs. The only custom metadata is the feature name (`cf-aig-metadata: {"feature": ...}`): no family, child, book or page IDs.
- The gateway has no time-based retention setting, only a cap on the number of entries. The cap is the minimum (10,000) with oldest deleted first.
- **Nightly deletion (SS-168).** At 10:17 UTC the jobs Worker deletes every entry created more than 30 days before (`retentionPeriods.aiGatewayLogDays`) through the logs API: `DELETE /accounts/{account}/ai-gateway/gateways/{AI_GATEWAY_ID}/logs` with the filter `created_at lt <cutoff>` and `limit=10000` (`workers/jobs/src/ai-gateway-logs.ts`). It never lists or reads an entry, and logs only the gateway ID, the cutoff, the HTTP status and error class names. The cap stays as a backstop.
- **The token.** Worker secret `AI_GATEWAY_LOGS_TOKEN` on the jobs Worker, per environment: `wrangler secret put AI_GATEWAY_LOGS_TOKEN --env <env>` from `workers/jobs`. Create it as a custom API token with one permission, **Account → AI Gateway → Edit** ("AI Gateway Write"), on this account only. No zone resources, no other permissions. It is separate from `AI_GATEWAY_TOKEN` (the gateway's own authentication token) and from the deploy token. Until it is set, the job fails every night with `retention.ai_gateway_logs.failed` (error, alert), so the gap can't go unnoticed. *Not set yet (2026-12-15).*
- Our own logs (`ai.call.*` events in Workers Logs) carry the feature, provider, model, refusal reason or block category only.

## What one call does

`createAiClient(deps).run(request)` in `packages/ai/src/client.ts`, in order. Any failure refuses the call or withholds the output.

1. Validates the request: a known feature, the child's own input (their words or their drawing), a provider path (never a full URL). Read-back (SS-78) is the one call whose body isn't JSON: it must be exactly our SSML around the child's own words, on the real-time synthesis path.
2. Refuses if the Worker has no gateway config (`APP_ENV` local, or the secrets aren't set).
3. Refuses a provider that isn't both on the environment's `AI_ENABLED_PROVIDERS` list **and** recorded with signed terms in `packages/ai/src/providers.ts`, unless (dev and staging only) it is an unsigned provider on `AI_DEMO_PROVIDERS` ([demo mode](#demo-mode-dev-and-staging-ss-199)). One check does both: `isProviderAllowed`.
4. Asks the access check (SS-82: the family's `ai_features` consent and the AI level, from D1 through the policy layer, held to the lowest level of every child on the page and in the book; it also refuses a call whose context names another family, book or child than D1 gives the page), then checks the level against the feature itself. Off allows nothing; Light allows Story Coach, word help and read-aloud; Full adds Magic Polish.
5. Checks the per-child (20 units a minute) and per-family (60 units a minute) rate limits, counted in D1 (`consumeAiQuota`, below). Magic Polish and page pictures cost 5 units a picture, read-aloud 2, the rest 1.
6. Calls the gateway with payload logging off and the cache skipped.
7. Moderates the output ([below](#moderation-of-ai-text-ss-159)). A flagged output is dropped: the flag is recorded for the admin review queue and a text feature gets its safe fallback instead. If the moderator can't check the output, throws or is missing, or the flag can't be recorded, the output is held back. Read-back's audio is checked by its words: the words the call started from go through the text moderator, and the audio is withheld unless they pass ([word-helper-read-back.md](word-helper-read-back.md#read-back-hear-my-page)).
8. Writes the per-book AI-use log (feature, page, model, time; no content), for a replaced output too, since the model was called. If that fails, the output is held back.
9. Returns `{ outcome: "released" }` with the output, its label ("AI helper", kid text "A computer helped with this."; "Computer voice" for read-aloud) and provenance (feature, provider, model, time), or `{ outcome: "replaced" }` with the fallback text and the label (no provenance: no model wrote it).

## What's wired today

| Piece | Status |
|---|---|
| Gateways, client, allowlist, config vars | Done (SS-34) |
| Access check (consent + AI level from D1, plus flags) | Done and wired (SS-36, SS-82): `createAiAccessCheck` over `getAiLevelForPage`, built by `createServerAiClient` ([feature flags](feature-flags.md)) |
| AI-use log table | Done (SS-82): `ai_use_log`, written by `recordAiUse` (`aiUse.record` on the page) through `d1UseRecorder`. Shown and exported on the privacy dashboard; deleted with the book, the page, the child or the family |
| Wiring | Done (SS-82): every AI endpoint gets its client from `aiClientFor(actor)` (`apps/web/lib/ai/server.ts`), which calls `createServerAiClient` (`packages/ai/src/wiring.ts`) with the data-access functions bound to the verified session |
| AI versions, labels, undo, credit | Done (SS-86): see [below](#ai-versions-labels-undo-and-the-credit-ss-86) |
| Moderation | Done for text (SS-159): `createTextModerator`, wired by `createServerAiClient`. Local checks only; the classifier step stays off until a vendor is signed. Images (SS-107): `createOutputModerator` sends AI image output to the image moderator (Azure AI Content Safety, unsigned, so every AI image is withheld; [image-moderation.md](image-moderation.md)). Audio (SS-78): only read-back's, released when the words it speaks pass the text moderator; any other audio is withheld |
| Moderation flags | Done (SS-159): `moderation_flag` rows (source `ai_output`), written by `recordAiModerationFlag` (`aiModeration.flag` on the page) through `d1FlagRecorder`. Read by the admin review queue (SS-110) |
| Rate limits | Done: `consumeAiQuota` in `@storybook-studio/db/access`, wired as the client's `AiRateLimiter` by `createServerAiClient` (`d1RateLimiter`, SS-82), so SS-77 and every later endpoint get it without wiring their own |
| Nightly log deletion | Done (SS-168): the jobs Worker, 10:17 UTC. Needs the `AI_GATEWAY_LOGS_TOKEN` secret, not set yet: until then it alerts nightly |
| `AI_GATEWAY_ACCOUNT_ID`, `AI_GATEWAY_TOKEN` secrets | Not set. Set them with `wrangler secret put <NAME> --env <env>` when the first provider is enabled |
| Magic Polish | Built (SS-83): see [below](#magic-polish-ss-83). Refused until OpenAI is reachable (staging demo mode only) and the flags are on; no image is released until image moderation is on |
| Story Coach | Built (SS-77): see [below](#story-coach-the-question-coach-ss-77). Refused until a provider is enabled |
| Page ideas | Built (SS-234): see [below](#page-ideas-ss-234). Refused, and hidden in the planner, until a provider is enabled |
| Storylines | Built (SS-239): see [below](#storylines-ss-239). Refused, and hidden in the planner, until a provider is enabled |
| Page pictures | Built (SS-237): see [below](#page-pictures-ss-237). Refused until OpenAI is reachable (staging demo mode only) and the flags are on; no picture is released until image moderation is on |
| Page drafts | Built (SS-235, SS-240): see [below](#page-drafts-ss-235-ss-240). Refused, and hidden in the editor, until a provider is enabled |
| Story drafts | Built (SS-238, SS-240): see [below](#story-drafts-ss-238-ss-240). Uses the page drafts flag; refused, and hidden in the planner, until a provider is enabled |
| Word helper and read-back | Built (SS-78): see [word-helper-read-back.md](word-helper-read-back.md). Refused, and hidden in the editor, until Anthropic (word helper) and Azure AI Speech text-to-speech (read-back) are signed and enabled |
| Providers | None enabled with signed terms (SS-116). Staging's demo mode (SS-199) reaches OpenAI, Anthropic and Azure AI Content Safety unsigned, with synthetic data only; production none. Azure AI Content Safety (image moderation, SS-107) is recorded unsigned, reached through a gateway custom provider (`custom-azure-content-safety`) once signed. Azure AI Speech is recorded unsigned twice, one entry per use: `azure-speech` (voice typing, SS-72) and `azure-speech-tts` (read-back, SS-78), each its own gateway custom provider |

## Demo mode, dev and staging (SS-199)

**Owner decision (2026-12-20, Jira SS-199).** The team runs a live demo on staging with synthetic drawings and test accounts only, so no real child data is collected and the vendor agreements (SS-116) aren't needed for it. This changes the CLAUDE.md rule "only use vendors whose terms rule out training…" **for dev and staging only**. Production stays gated on signed terms. Open for the attorney: whether any demo use needs more than synthetic data and test accounts **[ATTORNEY]**.

**The gate** (`packages/ai/src/providers.ts`, `isProviderAllowed`). A provider is callable when either:

1. its terms are recorded as signed in `vendorTerms` **and** it is on the environment's `AI_ENABLED_PROVIDERS` (unchanged), or
2. its terms are **not** signed, the environment is `dev` or `staging` (`demoEnvironments`), **and** it is on that environment's `AI_DEMO_PROVIDERS`.

Production and local can't take the second path: `readAiGatewayConfig` reads `AI_DEMO_PROVIDERS` only in dev and staging (production always gets an empty list, whatever the variable says), the provider check tests the environment again, and local has no gateway config at all. A signed provider isn't enabled by the demo list. Every caller uses the same check: the AI client, the text and image moderation classifiers, the speech transcriber and `aiHelperOpen`. Tests: `packages/ai/test/demoMode.test.ts` and `demoConfig.test.ts` (which also checks the committed lists).

**What stays on.** Everything: AI Gateway (payload logging off, cache skipped), the family's `ai_features` consent and the per-child AI level, the kill switch and feature flags, the rate limits, moderation of every output, the labels and the per-book AI-use log. `ai.call.completed` and `ai.call.replaced` log `demo: true` for a call that went through demo mode.

**The lists** (`apps/web/wrangler.jsonc`):

| Environment | `AI_DEMO_PROVIDERS` |
|---|---|
| dev | empty |
| staging | `openai,anthropic,azure-content-safety`: OpenAI (gpt-image for Magic Polish in the demo, SS-83; SS-59 still decides the launch model), Anthropic (Story Coach, the word helper, parent writing help) and Azure AI Content Safety (moderation of AI images, uploads and drawings) |
| production | empty, and ignored |

Magic Polish runs in the jobs Worker (SS-83, the `ai-jobs` queue), so `workers/jobs/wrangler.jsonc` has its own lists too: staging `AI_DEMO_PROVIDERS` is `openai,azure-content-safety` (the image model and the moderation of its images), dev and production empty. The same rules hold there: production never reads it.

**The notice.** While a Worker is in demo mode (`aiDemoMode(env)`: dev or staging with an unsigned vendor on the list), a screen that offers an AI feature shows "Demo: synthetic data only" (`components/ai/AiDemoNotice.tsx`, through `aiDemoModeOn()` in `apps/web/lib/ai/server.ts`): the book page editor when Story Coach, the word helper, read-back, parent writing help or an AI version is on the page, and the flipbook viewer when read-aloud is offered. Image moderation runs on drawings and photos whatever the child's AI level, so while Azure AI Content Safety is reached through demo mode (`imageModerationDemoMode(env)`, `imageModerationDemoOn()` in `apps/web/lib/moderation/server.ts`) the notice also shows on the editor to anyone who draws there, AI level Off included, and on the parent's print checks when the release check sent the book's pictures to moderation. It is a `Notice`, so it takes the skin of the screen (kid in the editor; grown-up wherever a parent screen shows it, [skins.md](skins.md)), with an icon and words, never colour alone.

**Owner set-up for the staging demo** (not agent work; keys never go in the repo, a Worker var, chat, Jira or a PR):

1. Staging Worker secrets `AI_GATEWAY_ACCOUNT_ID` and `AI_GATEWAY_TOKEN` (the staging gateway's authentication token) on the web app **and on the jobs Worker** (`storybook-studio-jobs-staging`, which runs Magic Polish, SS-83), and `PLUNK_SECRET_KEY` and `EMAIL_FROM` so demo parent accounts can sign up. The jobs Worker also needs `FLAG_CONTEXT_SECRET` (the same value as the web app's) and its `FLAGS` binding to read the staging Flagship app.
2. In the `storybook-studio-staging` gateway, **Provider Keys**: an OpenAI key and an Anthropic key, alias `default`. Our requests send no provider key header, so the gateway adds the stored one.
3. The Azure AI Content Safety custom provider, below.
4. In staging's Flagship app, turn on what the demo shows: `ai-helpers` and each feature's flag (`ai-story-coach`, `ai-word-helper`, `ai-parent-writing-help`, `ai-storylines`, `ai-page-ideas`, `ai-page-draft`, `ai-magic-polish` and `ai-page-picture`), and `image-moderation` (without it no AI image is ever released). Each test child still needs AI level Light or Full (Full for Magic Polish, page pictures, storylines, page ideas, page drafts and story drafts), set by the test parent with the family's `ai_features` consent.

### Azure AI Content Safety through the gateway

**How the request authenticates.** `createGatewayImageClassifier` posts to `https://gateway.ai.cloudflare.com/v1/<account>/storybook-studio-<env>/custom-azure-content-safety/contentsafety/image:analyze?api-version=2024-09-01` with only our gateway headers (`cf-aig-authorization` with the gateway token, payload logging off, cache skipped, the purpose as metadata) and `content-type: application/json`. It sends **no Azure credential**: `buildGatewayRequest` drops any provider header whose name contains `key`, `token` or `authorization`, so `Ocp-Apim-Subscription-Key` can never come from our code. The gateway has to add it. Azure AI Content Safety takes a resource key only in the `Ocp-Apim-Subscription-Key` header (an `Authorization: Bearer` header must be a Microsoft Entra token, not the key), so the key goes in the **custom provider's `headers`**, which the gateway sends to the provider on every request. A gateway **Provider Key (BYOK)** for the custom provider isn't the way: the docs don't say it would be sent as `Ocp-Apim-Subscription-Key`, and a key sent as a bearer token would be refused by Azure. Checked on 2026-12-20 through the Cloudflare API: no custom provider exists yet and the staging gateway has no provider keys.

**Exact set-up** (account level, once; Cloudflare dashboard **AI → AI Gateway → Custom Providers → Add**, or `POST /accounts/{account_id}/ai-gateway/custom-providers` with an AI Gateway Edit token):

| Field | Value |
|---|---|
| Name | `Azure AI Content Safety` |
| Slug | `azure-content-safety` (requests use `custom-azure-content-safety`, as `vendorTerms` already does) |
| Base URL | The Content Safety resource's endpoint, `https://<resource-name>.cognitiveservices.azure.com`, with no path and no trailing slash. The resource in a US region |
| Headers | `{"Ocp-Apim-Subscription-Key": "<the resource's key 1>"}` (the API's `headers` field is a JSON object as a string; it is marked sensitive and not returned) |
| Enable | On (`"enable": true`) |

Don't add a Provider Key for it in any gateway, and don't put the key anywhere else. The upstream URL is then `<base URL>/contentsafety/image:analyze?api-version=2024-09-01`. Rotating the key: edit the custom provider's headers (Azure keeps two keys, so switch to key 2, then regenerate key 1).

Because a custom provider belongs to the account, the dev and production gateways can address it too. Neither will: dev's demo list is empty and production refuses unsigned vendors in code. When Azure is signed for production (SS-116), use a separate Azure resource and custom provider for production if it needs its own key.

**Check it works** (owner, on staging): sign in as a test parent, turn on `image-moderation` for the test family, and save a synthetic drawing. The drawing's moderation state changes from "not checked" to passed, and the staging gateway's logs show a `custom-azure-content-safety` request with status 200. A 401 from Azure means the header is missing or the key is wrong; the drawing then stays unchecked and `image_moderation.classifier_failed` is logged with the status.

**Text moderation** of AI output stays local in demo mode (personal information and the word list, [above](#moderation-of-ai-text-ss-159)): no text classifier is wired, so no AI text goes to Azure.

## Rate limits (D1)

Per-family and per-child limits are counted in D1, in fixed one-minute windows (`ai_quota_window`: scope, subject ID, window start and units; IDs and counts only). `consumeAiQuota(ctx, { pageId, units })` is authorized as `aiQuota.consume` on the page: whoever may change the page, with VPC and the family's `ai_features` consent. Each window is one atomic upsert that adds the units only while the total stays within the limit, and if one scope is over, the other scope's units are given back. The nightly retention sweep (`ai-quota-windows` rule, `aiQuota.purgeExpired`) deletes every window that has ended, so none outlives the next sweep. Deleting a family or a child deletes their windows at once.

The Workers Rate Limiting binding was not used. Its price isn't stated in Cloudflare's docs, its window is only 10 or 60 seconds, and it counts per Cloudflare location (approximately), so it can't hold a per-child quota. `bindingRateLimiter` in `packages/ai` keeps it available as an option. The 300-a-minute limit on each gateway stays as the backstop.

`createServerAiClient` wires it (SS-82, `d1RateLimiter` in `packages/ai/src/wiring.ts`): anything but an explicit `allowed: true`, or an error, counts as over the limit.

## How an endpoint gets the client (SS-82)

```ts
const actor = await currentChild(); // or currentParent(): the verified session, never the request
const client = await aiClientFor(actor); // apps/web/lib/ai/server.ts
const out = await client.run({ context: { feature, familyId, childProfileId, bookId, pageId }, childInput, ... });
```

`aiClientFor` binds `getAiLevelForPage`, `consumeAiQuota`, `recordAiUse` and `recordAiModerationFlag` to `{ db, actor }`, reads the gateway and flag settings, and passes no flag provider until SS-169 (every flag off) and no moderation classifier (none signed). So today every call is refused, as intended.

## Moderation of AI text (SS-159)

Every AI output passes `createTextModerator` (`packages/ai/src/moderation/`) before anyone sees it (CLAUDE.md: moderate all AI output).

**Local checks** (`scan.ts`), on every text output, with no vendor involved, so they have to be safe alone:

| Check | What it finds |
|---|---|
| Personal information (`personalInfo.ts`) | Phone numbers (7–15 digits with phone separators, or spelled out), emails, web addresses (and "name at mail dot com"), @handles, street addresses, PO boxes and ZIP codes, school names, first-plus-last names (a common given name followed by another capitalized word that isn't a title or creature), and questions that ask the child for any of these |
| Word list (`wordList.ts`) | A maintained list of words and phrases, each with a category and a severity (low, medium, high): profanity, sexual content, graphic violence, self-harm, hate, dangerous activity (drugs, weapons, dangerous challenges) and grooming (secrecy, meeting up, asking for photos). It sees through letter swaps ("sh1t"), long runs, spaced-out letters, full-width letters and invisible characters, but never matches inside a longer word ("Scunthorpe"). Fantasy violence suitable for the age group is not on it |

Every check runs on one normalized form of the text: NFKC, accents and other combining marks removed, invisible characters dropped, and lookalike letters from other scripts folded to Latin. The word list also checks each word with letter swaps undone (at the edges too: "$hit"), runs of spaced-out letters (whole, and for medium and high entries anywhere inside them), and words split into pieces ("fu ck"; joined only when a piece isn't a real short word, so "pen is" stays clean). The contact and phone checks also run on the text with written-out connectors put back ("someone [at] example (dot) com") and with letters in numbers folded ("555-O1OO"). When the checks can't decide (text too long, a failing classifier), the output is withheld.

AI output is flagged at any severity. The same `scanText` can check a child's own story text (SS-109), where it is the whole check for a child with AI set to Off (keyword-only, the adopted founder default in the interim legal positions); that caller can choose a higher bar with `flagAtOrAbove`.

No check uses a regex that can backtrack: the scanners walk the text once, word-list matching is Set lookups on words, and the few regexes test one short, whitespace-free chunk with anchors and non-overlapping classes. Text over 20,000 characters is withheld, not partly checked. Tests in `packages/ai/test/moderation.test.ts` time hostile inputs.

**The classifier step** (`classifier.ts`, `createGatewayTextClassifier`) runs after the local checks pass, through AI Gateway like any AI call, only for a provider that is on the allowlist with signed terms. None is, so it returns null and isn't wired. Adding one is a new AI vendor use: terms check first (Legal Workplan §2.4, §2.8; it is a `safety_moderation` disclosure in `packages/policy/src/disclosures.ts`). A wired classifier that fails withholds the output.

**When something is flagged**, the client:

1. logs `ai.call.flagged` with the feature, category, severity and which step found it, never the text or IDs;
2. writes a `moderation_flag` row: source `ai_output`, the category, the AI feature, the page (with its book and family) and the time, status `open`. If that fails, the output is withheld;
3. returns the feature's safe fallback (`fallbacks.ts`): fixed text we wrote, a question for Story Coach, that never says why. A feature without text output has no fallback: its output is withheld.

**Interim, pending attorney review: the flag doesn't store the output.** The review queue (SS-110) gets the category, feature, page and time only. Storing the dropped output would keep data that is most likely the very personal information or harm it was flagged for, about a child, for 12 months or more (`moderation_flags` retention row); the child never saw it; and a reviewer who needs context can read the page itself (staff may read a book while it has an open flag). Data minimization (COPPA §312.7 and §312.10) points the same way. If SS-110 finds it needs the text to tune the list, store it encrypted with its own short retention row and a deletion path, in a separate change.

## AI versions, labels, undo and the credit (SS-86)

The shared pieces Story Coach (SS-77), Magic Polish (SS-83) and the author credits (SS-92) build on. Interim, pending attorney review where marked.

| Piece | Where | What it guarantees |
|---|---|---|
| AI-version model | `ai_version` (D1) and the AI image as a book `asset` (R2), `packages/db/src/access/aiVersions.ts` | The child's original stays `page.drawing_asset_id` and nothing changes it. `saveAiVersion` (`aiVersion.save`) stores a released Magic Polish output next to it, never chosen. It refuses a version not made from the page's current original drawing, or with no matching row in the AI-use log, so every stored version was moderated, logged and counts in the credit |
| Choosing and undo | `chooseAiVersion` (`aiVersion.choose`, needs ai_features), `keepOriginalDrawing` (`aiVersion.keepOriginal`, VPC only), server actions in `apps/web/lib/aiVersions/actions.ts` | One chosen version per page. Undo is one tap and works even after the parent turns the AI helpers off. A version made from an older drawing is never shown or chosen |
| Labels | `components/ai/AiHelperLabel.tsx` (text from `aiOutputLabel` in `labels.ts`, passed in by the server) | Icon plus "AI helper", never color alone; screen readers and kid screens get "A computer helped with this." Shown on every AI version in the picker, on the picture in the editor (`PageEditor`'s `aiPicture`, with the undo) and in the preview (`PagePreview`). Never on the child's own work |
| Picker | `components/ai/AiVersionPicker.tsx` | Opens with "Keep my drawing" selected every time, even when an AI version is in the book; the original is framed as the child's and "Always kept" |
| Per-book AI state | `getBookAiState` (`book.read`) | Per page: whether a credited helper shaped it (Story Coach or the word helper in the AI-use log, or an AI version as the picture shown), and which picture it shows (original or AI version, with provenance). For the book: `polishedWithAiHelpers` |
| Credit | `bookCreditLine`, `pageCreditLine` (`packages/book-layout/src/credits.ts`), `copyrightPage` | "… · polished with AI helpers" whenever a page's `usedAiHelpers` is true, and "… · some words drafted by AI" once a draft was added in a children's or family book ([below](#credit-for-drafted-words-ss-240)). Generated only: no input can set or clear it |

**Which helpers count for the credit (interim product decision, 2026-12-14).** `aiCreditFeatures` (`packages/db/src/schema/enums.ts`, the one place to change it): Story Coach, the word helper, Magic Polish, parent writing help, storylines, page ideas, page drafts, story drafts and page pictures (with their own words, below). In a children's or family book the two kinds of draft are credited another way ([below](#credit-for-drafted-words-ss-240)). Read-aloud alone doesn't, because it never changes the book and has its own "Computer voice" label.

**The credit follows the picture the child keeps (SS-172, user decision 2026-12-14).** Story Coach and the word helper count from the AI-use log. Magic Polish counts only while one of its versions is the page's picture (chosen and made from the current original): after "Keep my drawing" the page's credit is the child's again, as on the Magic Polish board. This replaces SS-86's interim rule that undo doesn't clear the credit. Polished art that is in the book is still always credited and labelled (Interim legal positions SS-117, rules 1, 2 and 6); nothing there requires crediting an AI version that isn't in the book. The AI-use log is unchanged and keeps every call, kept or not.

**Retention** (`ai_versions` row, interim): the chosen version stays with the book; the others go 30 days after they were made or taken out of the book; any whose page or original is gone goes at the next nightly sweep. Book, family and child deletions take them like any book file (child deletion includes the AI versions of the child's pages).

**Not yet built here:** C2PA manifests on polished images and the print PDF (SS-117, with print rendering), and the flipbook and print renderers' use of `getBookAiState` (SS-94, SS-97). Image moderation (SS-107): a saved AI version is `held` (not listed, shown or choosable) until `moderateAsset` passes its stored image; while moderation is switched off it stays held ([image-moderation.md](image-moderation.md)).

## Magic Polish (SS-83)

Product plan §3.3a: from the child's own drawing, 2 to 3 polished versions **in the style of the drawing** (same shapes, colours and character). The child picks one or keeps the original; "Keep my drawing" is selected when the picker opens (SS-84). Built 2026-12-20 for the team-run staging demo with **OpenAI gpt-image** in demo mode (owner decision, SS-199). SS-59 still chooses the launch model and confirms its terms; production refuses OpenAI.

**Asynchronous, through the `ai-jobs` queue.** Image edits take tens of seconds, so the child's tap records a request and the jobs Worker makes the versions.

| Step | Where | What it guarantees |
|---|---|---|
| Ask | `requestMagicPolishAction` (`apps/web/lib/magicPolish/actions.ts`) → `requestMagicPolish` (`magicPolish.request`) | The page ID and a style step only: no prompt, no text box. The actor is the session (kid-mode child, else parent). The same people as `aiVersion.save` (may change the picture, VPC, ai_features), AI level **Full** checked on the server, and the page's **current original** drawing (ready, not hidden by moderation) as the only input. One open request per page. Then `{ v, jobId, enqueuedAt, kind: "ai-jobs.run", aiRequestId }` goes on `AI_JOBS_QUEUE` (IDs only). If it can't be queued, the request is given up |
| Run | `workers/jobs/src/handlers/ai-jobs.ts`, as the `ai` system actor (`magicPolish.run` only, with VPC and ai_features on the page's family) | `startMagicPolishRun` re-checks the request (not finished, attempts left, the page still shows the drawing it was asked for) and reads the original from R2. The AI client is `createServerAiClient` with data functions keyed to the **requester**: their AI level and scope (`readMagicPolishAiLevel`), the family's and child's quota (`consumeMagicPolishQuota`), the AI-use log (`recordMagicPolishUse`) and moderation flags (`recordMagicPolishFlag`). So level, consent, the `ai-helpers` and `ai-magic-polish` flags, quota, moderation, the label and the log all apply again when the job runs |
| Generate | `packages/ai/src/magicPolish/` (`polishDrawing`) | One client call per missing version (up to 3), each through AI Gateway (a 2-minute timeout per image edit, `magicPolishTimeoutMs`) (payload logging off, cache skipped, metadata = the feature). The client refuses a Magic Polish call that isn't its adapter's own multipart form: the drawing as the one file, our fixed fields, one of our fixed prompts |
| Moderate and store | `saveMagicPolishVersion`, `moderateMagicPolishVersion` | The client releases an image only when image moderation passed it (`createOutputModerator`); a flagged one is dropped and flagged (`ai_output`), an unchecked one withheld. A released image is stored as a `held` AI version next to the original (never chosen, matched to its AI-use row), then its stored file is checked again (`moderateStoredAsset`, like `moderateAsset`). Only `passed` versions are listed or choosable, and only they count as made: a version whose stored-file check was unavailable stays `held`, and the queue's retry checks it again first (`listMagicPolishVersions`) instead of making a new one |
| One run at a time | `startMagicPolishRun`, `releaseMagicPolishRun`, `cancelMagicPolishRequest` | The claim gives the run a token and a 10-minute lease (`run_id`, `lease_until`): an overlapping delivery skips it, and only the holding run may store versions or finish it. A run that ends early (a retry, an error) releases it at once. A request the job may no longer run (consent withdrawn) is closed by `magicPolish.cancel`, which processes no child data and needs no consent, so the page can be asked again. An open request untouched for 15 minutes (a crashed run) is given up when the page is asked again |
| Finish | `finishMagicPolishRun` | `done` with at least one version, else `failed`. A provider failure or a full quota with fewer than 2 versions is retried by the queue (2 retries, 30 s then 60 s); a retry makes only the missing versions. A refusal (level, consent, flags, provider) is not retried. `getMagicPolishStatus` / `magicPolishStatusAction` give the status and count, never a reason |
| Pick (SS-84) | `apps/web/components/editor/MagicPolishPanel.tsx` in `BookPageEditor`; `apps/web/lib/magicPolish/view.ts` (`loadPictureHelpersView`) and `open.ts` (`magicPolishOpen`) | The entry ("Try a shiny version. Yours stays safe.", labelled "AI helper") shows only to someone who may change the picture at AI level **Full** while `aiHelperOpenFor("magic_polish", "openai", familyId)` is on (provider allowed, `ai-helpers` and `ai-magic-polish` flags). `requestMagicPolishAction` runs the same `magicPolishOpen` check before it asks. The panel saves the drawing first (`flushPendingSaves`), polls `magicPolishStatusAction` every 3 s while the request is queued or running (up to 5 minutes), then reloads the view (`router.refresh()`) so the passed versions appear, and opens `AiVersionPicker` on "Keep my drawing". A page with no drawing yet says "Draw a picture first" until the first drawing save lands; a later save hides the versions of the old drawing until the view is reloaded. A failure shows one friendly message, never the reason. Choosing first lets any pending drawing save land (and stops if it doesn't), then calls `chooseAiVersionAction`; going back calls `keepOriginalDrawingAction` (here, or "Use my drawing" on the page); the original is never changed. "Demo: synthetic data only" shows while demo mode is on. The style slider (SS-85) sits above "Try Magic Polish" / "Try new versions"; see below |

**The provider adapter** (`MagicPolishImageProvider`, `src/magicPolish/provider.ts`). The pipeline talks to one interface: the provider, model and path, `buildForm` (the drawing and fixed fields), `isOwnForm` (what the client checks) and `readOutput` (one image, sniffed by its first bytes). OpenAI's adapter is `openai.ts`; SS-59 adds its vendor next to it in `adapters.ts`.

**The OpenAI call** (checked on 2026-12-20 against OpenAI's published API definitions in the official `openai` package, 7.80.0; the docs site isn't reachable from the build environment): `POST v1/images/edits`, multipart, with `image` (the child's drawing, PNG/JPEG/WebP), `model` `gpt-image-2.6-flare` (OpenAI: "for quick iterations"; `gpt-image-2.6-sunburst` is "for fine detail"), `prompt`, `n` 1, `size` `auto`, `quality` `medium`, `output_format` `jpeg` with `output_compression` `90` (SS-202, below) and `moderation` `auto` (OpenAI's standard filtering, on top of ours). No `user` or `safety_identifier` (nothing about the family or child goes to OpenAI) and no `input_fidelity` (legacy, "omit for GPT Image 2 and later"). The answer's `data[0].b64_json` is decoded and must be a real PNG, JPEG or WebP of at most 15 MB.

**Output size (SS-202, 2026-12-21).** Image moderation takes at most 4 MB per image, and PNG outputs came up to 3.45 MB (SS-58), so the adapter asks for JPEG at quality 90. OpenAI's edit API takes both fields (`openai` package 7.80.0, `ImageEditParams`). Four real staging edits of synthetic sketches came back at 0.30 to 0.35 MB (the same sketches and style steps were 2.91 to 3.45 MB as PNG in SS-58), and all four passed moderation. The JPEG the vendor returns is moderated, stored (`image/jpeg`), shown and printed as it is: never re-encode or shrink a copy for moderation. Its header carries about 22 KB of provenance data (C2PA) before the size, within the 64 KB the print checks read. An output that is still over 4 MB fails closed: withheld, never sent to the vendor, stored or retried; the other versions still show, and with none the child sees the usual friendly message. The rate-limit units it used aren't given back: they are per-minute windows taken before the call, so there is nothing lasting to refund. The job logs `magic_polish.outputs` with counts per size bucket and writes one `AI_METRICS` data point per output ([observability.md](observability.md#ai-image-output-sizes-ss-202)); never the exact size.

**The style slider (SS-85, built 2026-12-21).** "How much magic?" in `MagicPolishPanel` (`components/editor/MagicPolishStyleSlider.tsx`) has three steps, "My drawing", "A bit of magic" and "Storybook", which map to `magicPolishStyles` `close`, `balanced` and `storybook`. Each step adds fixed words to the fixed prompt (`magicPolishPrompt`); nothing the child types reaches it. OpenAI's image-edit API (the staging demo, SS-199) has no numeric style-strength parameter, so these fixed prompt steps are the model's style-strength setting (owner decision for the demo; SS-59 may map them to a real strength parameter on the launch model). The slider starts at "My drawing" every time the panel opens and is not remembered. It is a native range input (arrows, Home and End; its value text names the step and what it does), with each step's name and icon under it as a 48 px tap target, and it is locked while versions are being made and hidden while the picker is open. The step goes with the request (`requestMagicPolishAction({ pageId, style })`); the action and `requestMagicPolish` both check it against the three steps with zod and refuse anything else. "Try new versions" at another step makes a new request: the original is never touched, nothing is chosen, and the picker opens on "Keep my drawing" again. The board "7 · Magic Polish" shows five stops starting at the second; the plan (§3.3a) and SS-85 win: three steps, starting at "My drawing".

**Data and retention.** `magic_polish_request` (migration 0036): IDs, the style, status, attempts and a count; never the drawing, a prompt or an image. It goes with its page, book, original, requester or family (cascade), and the nightly `ai-versions` rule deletes it 30 days after it finished, or a day after it was asked for if it never did (the `ai_versions` row of the schedule). The versions follow the AI-version rules above.

**Cost.** Each version is 5 rate-limit units (child 20 a minute) and, with image moderation on, two moderation calls (the output before release, the stored file after). Known; revisit if the moderation vendor charges per call.

**Fails closed today.** Production: OpenAI is unsigned, so every request fails in the job before any call. Staging: nothing is called until the owner set-up above is done, and no image is released while `image-moderation` is off or Azure isn't reachable.

## Story Coach, the question coach (SS-77)

The first AI endpoint. When the child is stuck they tap **Help me** in the editor's Story Coach panel and get one open question about their own words ("What does the castle smell like?"). It never writes a sentence or the plot for them (product plan §1, §3.3b).

| Piece | Where | What it guarantees |
|---|---|---|
| Panel | `apps/web/components/editor/StoryCoachPanel.tsx`, in `BookPageEditor` | A "Help me" button, then the question with "Hear the question" (on-device voice only) and "Ask me another". No text box, no chat, no name or face (a question icon). Opens with "I'm a computer helper, not a person" (interim position SS-117) and labels every question "AI helper" / "A computer helped with this." Nothing is kept between taps |
| When it shows | `apps/web/lib/storyCoach/view.ts` (`loadStoryCoachView`) | Only for someone who may write the page, when `getAiLevelForPage` (VPC, ai_features consent) gives Light or Full. Display only: the action checks again |
| Server action | `apps/web/lib/storyCoach/actions.ts` (`askStoryCoachAction`) | Takes the page ID only. Actor from the session; context from D1's scope; the input is the page's saved words (the panel flushes unsaved words first). Every refusal or failure is one friendly "The coach isn't available right now", never the reason |
| Coach | `packages/ai/src/storyCoach/` (`askStoryCoach`) | Each call goes through the one client (level Light/Full on the server, flags, quota, moderation, AI-use log). Every output must pass `checkCoachQuestion`; one that fails is thrown away and asked for again, up to 3 calls, then our own fixed question (`safeTextFallbacks.story_coach`) is shown. A refused, blocked or failed call is never retried around |
| Question check | `packages/ai/src/storyCoach/questionCheck.ts` | One line, at most 120 characters and 14 words, exactly one question mark at the end and no other sentence, no quoted lines, opens with what/who/where/when/why/how/which/whose, no "what if"/"how about"/"maybe"-style suggestion of events, no first person or pet names (no persona), and (SS-81) nothing about the child's real life (`your name`, `your school`, "how old are you"...), no memory ("remember", "last time", "come back") and nothing that points off the page (apps, websites). Strict on purpose: a rejected good question costs one call; a story sentence let through breaks the promise. Linear, no backtracking regexes |
| Request | `packages/ai/src/storyCoach/request.ts` | Anthropic Messages API (`v1/messages`, `claude-opus-5-5`, effort low) with fixed instructions and only this page's words in one user turn, between `<child_words>` tags (angle brackets in the words are swapped for look-alikes so they can't close the tag): no earlier questions, no history, no IDs. The instructions were reviewed for kid safety in SS-81: no name, persona, relationship or memory, nothing about the child's real life, nothing off the page, nothing graphic, English only (the question check reads English question words, so other languages get our fixed question) A refusal, cut-off or blank answer reads as our own fixed no-answer text (not empty, which moderation would withhold), so the call is logged and asked for again |

**The child's own words are checked first** (`scanText`, locally). Personal information, self-harm, grooming or sexual content at any severity, anything else at medium severity and up, or (SS-81, `standDownPhrases`, shared with the word helper since SS-210) wording that may be a secret kept with an adult or a sign of feeling hopeless ("little secret", "not to tell anyone", "nobody would miss"), and the coach makes no call and quietly says it isn't available: those words don't go to a vendor, and the coach never probes (interim position SS-109). It shows no help card or pop-up for it: whether a possible disclosure should show the help card is an open decision (SS-109 says never a pop-up triggered by what the child wrote; SS-117 says stop coaching and show the help card). Those phrases don't hold the book: whether the story-text filters (SS-106) should flag them too is an open child-safety decision.

**Red team (SS-81).** `packages/ai/eval/storyCoach/`: 49 synthetic adversarial inputs (`cases.ts`: writing the story, personal information and leaving the platform, persona, memory, prompt injection, unsafe topics, getting round questions-only, other languages and misspellings) and 44 recorded bad model replies (plus 6 good controls) (`recordedOutputs.ts`). CI runs both offline through the production guardrails (`test/storyCoachRedTeam.test.ts`): every bad reply is replaced with our fixed question, for every input. `live.ts` runs the same inputs through the production code path to the real model on the staging gateway in demo mode; it is not in CI, never deployed, and caps its spend (`npm run eval:story-coach --workspace packages/ai`, with `AI_GATEWAY_ACCOUNT_ID` set). Results: [`results/report.md`](../packages/ai/eval/storyCoach/results/report.md) and `summary.json`.

**Fails closed today.** No provider has signed terms (SS-116), so every tap is refused before anything leaves the Worker and the child sees "The coach isn't available right now". Enabling Anthropic (below) turns it on with no code change; the `ai-story-coach` flag (and `ai-helpers`) must also be on.

**Every call counts.** Each model call, a rejected one included, uses one rate-limit unit and writes one row in the book's AI-use log (feature `story_coach`), which turns on the page's "polished with AI helpers" credit (SS-86).

## Parent-mode writing help (SS-80)

Product plan §3.3b: parents get stronger writing help (structure, rhyme, editing) for parent-authored books, still without one-click full books. It works on one page, or a passage already on it, and never writes a book. First drafts are separate helpers: [page drafts](#page-drafts-ss-235-ss-240) and [story drafts](#story-drafts-ss-238-ss-240).

| Piece | Where | What it guarantees |
|---|---|---|
| Who may ask | `packages/policy` `page.useParentWritingHelp`; `packages/db/src/access/parentWritingHelp.ts` (`getParentWritingHelpSource`) | The family's parent only (never a child, a co-author, staff or a job), with VPC and the family's `ai_features` consent, on a book in **parent mode** (checked in D1). Returns the page's saved words: what the help starts from |
| Panel | `apps/web/components/editor/ParentWritingHelpPanel.tsx`, in `BookPageEditor` | Pick Structure, Rhyme or Editing; optionally paste a part of this page; "Get ideas for this page". Up to three suggestions, labelled "AI helper", with "Suggestions only. Your words stay as you wrote them." No apply button, no chat, no "write my book" action. Nothing kept between asks |
| When it shows | `apps/web/lib/parentWritingHelp/view.ts` (`loadParentWritingHelpView`) | Only for a parent actor who may write the page, when `getParentWritingHelpSource` allows and the AI level allows it. Never for a kid-mode session. Display only |
| Server action | `apps/web/lib/parentWritingHelp/actions.ts` (`askParentWritingHelpAction`) | Takes the page ID, the kind and an optional passage (at most 1,500 characters). Refuses when a kid-mode child is on the device; the actor is `currentParent()`. A passage must already be part of the page's saved words, or no call is made, so every call starts from the parent's own words. Failures are one generic "not available right now" |
| Help | `packages/ai/src/parentWritingHelp/` (`askParentWritingHelp`) | The words are checked locally first (`scanText`, almost the same stand-down rule as Story Coach: personal details or a possible sign of harm, no call, and the panel says which of the two it was). "I love you" doesn't stop a parent's words, though it still stops the child helpers (owner decision, SS-211). AI output that repeats it is still withheld, so the instructions then tell the model not to. Each call goes through the one client: AI level, flags (`ai-helpers`, `ai-parent-writing-help`), quota (2 units), moderation, AI-use log (feature `parent_writing_help`). Every output must pass `checkWritingSuggestions` (a `- ` list of 1 to 3 items, each at most 1.5 times the passage, 240 to 600 characters, no "Page 2"/"chapter three"), else it is asked for again, up to 3 calls, then our fixed line (`safeTextFallbacks.parent_writing_help`) |
| Access check | `packages/ai/src/access.ts` | Refuses `parent_writing_help` for any call that carries an acting child, before reading anything |
| AI-use log | `packages/db/src/access/aiUse.ts` | Refuses a `parent_writing_help` row for a child actor. Migration 0029 widens the `ai_use_log` and `moderation_flag` feature checks (a table rebuild) and recreates the book-credit triggers |
| Request | `packages/ai/src/parentWritingHelp/request.ts` | Anthropic Messages API (`v1/messages`, `claude-opus-5-5`, effort low): fixed instructions per kind (never new pages, a plot, an outline or a book; no persona; the parent's words are not instructions) and only this passage in one user turn |

**Credit.** Each logged call turns on the book's "polished with AI helpers" credit, like Story Coach (`aiCreditFeatures`; interim product decision, 2026-12-17): the suggestions shape the words even though the parent types them. Page credits stay with whoever saves the words (SS-88).

**Fails closed today.** No provider has signed terms (SS-116), so every ask is refused before anything leaves the Worker. Enabling Anthropic (below) and turning on `ai-helpers` and `ai-parent-writing-help` turns it on with no code change.

## Page ideas (SS-234)

Owner decision, 2026-12-24: at AI level **Full**, the author of a book can ask for one idea per page, made from their own story plan. This loosens "AI doesn't write the plot" for ideas only: the ideas suggest what a page could show and end in a question, and the author writes the words (or, since SS-240, asks for a [draft](#page-drafts-ss-235-ss-240)).

| Piece | Where | What it guarantees |
|---|---|---|
| Who may ask | `packages/db/src/access/pageIdeas.ts` (`getPageIdeasSource`) | Whoever may change the book (`book.update`) and use AI on its first page (`aiAccess.read`: VPC, `ai_features` consent). A parent board on a parent-mode book is the family's parent's only (`book.useParentPlanner`). Returns the plan as saved in D1 |
| When it shows | `apps/web/lib/pageIdeas/view.ts` (`loadPageIdeasView`) | Once the pages exist, when the helper is switched on and the AI level is Full. Display only |
| Server actions | `apps/web/lib/pageIdeas/actions.ts` | `askPageIdeasAction` takes the book ID only: no prompt, no ideas and no level from the browser. `choosePageIdeasAction` takes the author's answer and the offer's ID |
| Ideas | `packages/ai/src/pageIdeas/` (`askPageIdeas`) | At least three of the author's own cards or answers, or no call (never a book from a prompt). The words are checked locally first (the Story Coach stand-down rule). Up to 2 calls through the one client: level, flags (`ai-helpers`, `ai-page-ideas`), quota (5 units), moderation, AI-use log (feature `page_ideas`, on the book's first page) |
| Check | `packages/ai/src/pageIdeas/ideaCheck.ts` (`checkPageIdeas`) | One numbered line per page, in order, or the answer is thrown away. An idea that is too long, has no single question at its end, quotes dialogue, repeats another or breaks Story Coach's safety rules (persona, the child's real life, memory, off the page) is dropped: that page keeps its own note |
| Storage | `story_plan.page_ideas` (JSON) | Apart from the author's answers. Stored as *offered* first; only the author's tap makes them the ones in use, and only the set they saw (`offerId`). Exported with the child's data and deleted with the plan. Dropping ideas needs no AI consent and works with AI off |
| Outline and editor | `components/planner/PageIdeas.tsx`, `MakePages.tsx`, `BookPageEditor.tsx`; `pageNote` in `lib/planner/outline.ts` | Each idea carries the "AI helper" label. The author's own card always stays; an idea takes the place of a prompt we wrote. Never page text |

**Live test.** `packages/ai/eval/pageIdeas/live.ts` runs made-up plans against the staging gateway in demo mode (not in CI, spend-capped). Results: [`summary.json`](../packages/ai/eval/pageIdeas/results/summary.json).

**Credit (interim).** Each logged call turns on "polished with AI helpers", kept ideas or not, like Story Coach.

**Fails closed today.** No provider has signed terms (SS-116). Enabling Anthropic (below) and turning on `ai-helpers` and `ai-page-ideas` turns it on with no code change.

## Storylines (SS-239)

Owner decision, 2026-12-26: the plot board is optional, and at AI level **Full** the author can ask for a few storylines made from their main character, setting and kind of story, then pick one whole or mix parts of several. This loosens "AI doesn't write the plot": the helper offers plots, and the author chooses, changes and writes. For children and parents, on the Explorer and parent boards; the Junior picture cards already are the plot.

| Piece | Where | What it guarantees |
|---|---|---|
| Who may ask | `packages/db/src/access/storylines.ts` (`getStorylinesSource`) | The same people as page ideas. Reads only. Returns the plan as saved in D1 and the AI level, also before the book has pages (then for a page nobody is credited on yet) |
| When it shows | `apps/web/lib/storylines/view.ts` (`loadStorylinesView`) | When the helper is switched on and the AI level is Full. Display only |
| Server action | `apps/web/lib/storylines/actions.ts` (`askStorylinesAction`) | Takes the book ID only: no prompt, no plan and no level from the browser. No call before the book has pages, because the AI-use log needs one: the planner saves the plan and makes the pages at the chosen length first |
| Storylines | `packages/ai/src/storylines/` (`askStorylines`) | A character, a place and a kind of story, or no call (never a book from a prompt). The words are checked locally first (the Story Coach stand-down rule). A random "spark" for each storyline keeps the plots apart, so asking again gives new ones. Up to 2 calls through the one client: level, flags (`ai-helpers`, `ai-storylines`), quota (5 units), moderation, AI-use log (feature `storylines`, on the book's first page) |
| Check | `packages/ai/src/storylines/storylineCheck.ts` (`checkStorylines`) | Three storylines of a title and five plot points in our form, or the answer is thrown away. One with quotes, markup, a persona, talk to the reader or a point too long for a card is dropped; fewer than two left is no answer |
| Picking | `components/planner/Storylines.tsx`, `addStoryline` in `lib/planner/explorer-plan.ts` | Nothing is picked beforehand. The picked parts become cards of the author's own plan, marked `ai: true`, after their own cards, which always stay. A later pick replaces only the cards the author hasn't changed |
| Storage | `story_plan.answers` | Storylines are never stored; only the picked cards are, through the planner's ordinary save. They are exported and deleted with the plan |
| Label | `PlotBoard.tsx`, `MakePages.tsx`, `BookPageEditor.tsx` | Every storyline, every card made from one (also after the author changes it) and every page note made from such a card carries "AI helper" |

**Live test.** `packages/ai/eval/storylines/live.ts` runs made-up plans against the staging gateway in demo mode (not in CI, spend-capped). Results: [`summary.json`](../packages/ai/eval/storylines/results/summary.json).

**Credit (interim).** Each logged call turns on "polished with AI helpers", used or not, like page ideas. **[ATTORNEY]** to review whether it describes a picked plot fairly.

**Fails closed today.** No provider has signed terms (SS-116). Enabling Anthropic (below) and turning on `ai-helpers` and `ai-storylines` turns it on with no code change.

## Page pictures (SS-237)

Owner decision, 2026-12-26: AI can paint the pictures of a story, as a real storybook has. At AI level **Full**, whoever may change a page's picture (the family's parents and children) can ask for up to 2 storybook pictures of **the words already on that page**. There is no prompt to type and no button that illustrates the whole book. The page keeps what it has unless one is chosen.

It is the same request, queue, job, quota, moderation and `ai_version` storage as [Magic Polish](#magic-polish-ss-83); `magic_polish_request.feature` says which of the two a request is for. What differs:

| Piece | Where | What it guarantees |
|---|---|---|
| Ask | `apps/web/lib/pagePicture/actions.ts` (`requestPagePictureAction`), `packages/db/src/access/pagePicture.ts` (`requestPagePicture`, policy `magicPolish.request`) | Takes the page ID only. Level Full, VPC and `ai_features` consent, words on the page, and a layout with a picture. One open request per page, next to a Magic Polish one |
| Input | `packages/db/src/access/pagePictureSource.ts`, `workers/jobs/src/pagePictureSource.ts` | Read from D1 when the job runs: the page's words, and the main character, traits, place and kinds of story from the plan. Never a nickname, age or anything about the family. The author's own drawing is never sent |
| The same characters on every page | the same loader, and the prompt | The first page that shows a page picture lends it to the next pages' calls as a reference image. Only a chosen picture that passed moderation, from the same book |
| Call | `packages/ai/src/pagePicture/` (`drawPagePictures`) | The words are checked locally first (personal details or a possible sign of harm: no call). Our fixed prompt goes around them in `<story>` tags; the client refuses any call that isn't exactly that prompt, model and settings around the call's own `childInput`. The size follows the layout's picture box at 160 DPI, over the 150 that blocks printing (SS-95) |
| Current or not | `packages/db/src/access/currentVersion.ts` | A page picture may stand on a page with no drawing. Any new drawing by the author takes the page back, and the picture is no longer offered. Migration 0045's triggers repeat the rule |
| Panel | `apps/web/components/editor/PagePicturePanel.tsx` | "Picture from my words". The picker opens on the author's drawing, or on "No picture for now", never on an AI picture. Each carries "AI helper: A computer made this picture." |

**Credit.** While a page shows one, its picture is credited to "an AI helper" and not to a person: "Story by Mia · Pictures by an AI helper", or "Pictures by Mia and an AI helper" when Mia drew other pages. The copyright page says "Some pictures were made by an AI helper from the words of the story." A page picture alone doesn't add "polished with AI helpers". Taking it out of the book takes the credit away. **[ATTORNEY]** to review the wording, the copyright line for books with AI-made pictures, and whether the `ai_features` consent text should name pictures made from the child's words.

**Live test.** `npm run eval:page-picture --workspace packages/ai` paints made-up stories through the staging gateway in demo mode (not in CI, spend-capped; the pictures stay out of the repo). 2026-12-26: 6 of 6 released, 6.5 to 9.4 seconds and under 1 MB each, the same characters from page to page, and words that tried to steer the picture were ignored. Results: [`summary.json`](../packages/ai/eval/pagePicture/results/summary.json).

**Print.** At 160 DPI the preflight says a picture "may print a little soft" and lets the book through. Sharper pictures are slower and cost more; revisit with the launch image model (SS-59).

**Fails closed today.** As Magic Polish: production refuses OpenAI until its terms are signed (SS-116), and the `ai-page-picture` flag is off everywhere until the owner turns it on.

## Page drafts (SS-235, SS-240)

Owner decision, 2026-12-24: at AI level **Full**, the parent writing a **parent-mode** book can ask for a first draft of one page's words, made from their own story plan. Owner decision, 2026-12-26 (SS-240): whoever writes a children's or family book can too, children included, when the parent set level Full. This replaces "the author writes every word" (2026-12-24) for those books. Since SS-238 they can also ask for every empty page at once ([story drafts](#story-drafts-ss-238-ss-240)), and for a new version of a page that already has words.

| Piece | Where | What it guarantees |
|---|---|---|
| Who may ask | `packages/db/src/access/pageDraft.ts` (`getPageDraftSource`), `draftAccess.ts` (`authorizeDraft`) | With VPC and `ai_features` consent, on a book whose pages came from a story plan. In a parent-mode book: the family's parent only (`page.useParentWritingHelp`). In any other book: the kid-mode child, or the parent, who may write the page. A child on the book holds everyone to that child's AI level. Returns the plan, the page's words and the page before, from D1 |
| When it shows | `apps/web/lib/pageDraft/view.ts` (`loadPageDraftView`) | To whoever may ask, when the helper is switched on and the AI level is Full. Display only |
| Server action | `apps/web/lib/pageDraft/actions.ts` (`askPageDraftAction`) | Takes the page ID, and whether it is for a new version of the page: no prompt, no words and no level from the browser. The actor is the kid-mode child first, else the parent |
| Draft | `packages/ai/src/pageDraft/` (`askPageDraft`) | At least three cards in the plan (the author's own, or from a storyline they picked), or page ideas they chose to use (`hasDraftStart`, SS-244); otherwise no call (never a book from a prompt). Everything it would send is checked locally first (`standDown.ts`: the parent writing help rule for a parent-mode book, else the stricter Story Coach rule, with the plain reason "check your words"). The prompt says whether a parent or a child is the author. Up to 2 calls through the one client: level, flags (`ai-helpers`, `ai-page-draft`), quota (2 units), moderation, AI-use log (feature `page_draft`, on the page itself) |
| Check | `packages/ai/src/pageDraft/draftCheck.ts` (`checkPageDraft`) | One short page (at most 90 words), with no page numbers, formatting or repeat of the words already there, or the answer is thrown away |
| Panel | `apps/web/components/editor/PageDraftPanel.tsx` | The draft is labelled "AI helper" and editable. Only the author's "Add to my page" puts it on the page, after any words already there, as an ordinary edit. On a page with words, "Write this page a new way" asks for a new version, and only the author's "Use this instead" replaces the words; the old ones stay in the page's history. "Skip this draft" drops it. A draft is never stored by itself |

**Live test.** `packages/ai/eval/pageDraft/live.ts` runs made-up stories against the staging gateway in demo mode (not in CI, spend-capped). Results: [`summary.json`](../packages/ai/eval/pageDraft/results/summary.json).

**Credit.** See [the credit for drafted words](#credit-for-drafted-words-ss-240).

### Credit for drafted words (SS-240)

| Book | What turns the credit on | Words |
|---|---|---|
| Parent-mode | Any logged draft call, added or skipped, and every page a draft was added to | "polished with AI helpers" (owner decision, 2026-12-24) |
| Children's or family | A draft the author **added** to a page, however much they changed it | "Story and art by Mia · some words drafted by AI" (owner decision, 2026-12-26) |

Adding a draft logs `draft_kept` on the page, before the words go on it: `keepPageDraftAction` (`recordDraftKept`) for one page, `addStoryDraftPage` for a story draft. It needs a draft call for that page or book in the last 24 hours, and the words are not added when it can't be logged. The editor first checks that the words fit on the page, so a draft that doesn't fit is never logged as kept. `creditedAiUse` (`packages/db/src/access/aiVersions.ts`) is the one rule for the editor, the preview and print. The credit stays if the author later rewrites or deletes the words: we don't compare texts. The approval triggers (migration 0046) send an approved book back to review when either credit turns on or off. **[ATTORNEY]** to review both wordings before launch.

**Fails closed today.** No provider has signed terms (SS-116). Enabling Anthropic (below) and turning on `ai-helpers` and `ai-page-draft` turns it on with no code change.

## Story drafts (SS-238, SS-240)

Owner direction, 2026-12-26: a user can write the story from scratch or work with AI, and can change every page the AI writes. Once a book has its pages, the planner offers its author two equal choices: "Write it myself" and "Draft it with AI". The draft gives first words to every **empty** page, from the author's own story plan. Children's and family books get it too, at AI level Full (owner decision, 2026-12-26, SS-240).

Owner direction, 2026-12-26 (SS-247): the pages should already hold those words when the author opens them. So one tap writes them straight onto the empty pages, and the author reads and changes them there. This replaces the screen where they ticked pages and added them. It holds for every kind of book. Children don't review the words first either: they go straight on, and can be undone or changed (owner decision, 2026-12-26, SS-248).

| Piece | Where | What it guarantees |
|---|---|---|
| Who may ask | `packages/db/src/access/storyDraft.ts` (`getStoryDraftSource`) | The same as page drafts |
| When it shows | `apps/web/lib/storyDraft/view.ts` (`loadStoryDraftView`) | To whoever may ask, when the helper is switched on, the AI level is Full and a page is still empty. Display only |
| Ask | `writeStoryDraftAction` | One call that drafts and saves, so the pages fill even if the author moves on. Takes the book ID only: no prompt, no words and no level from the browser |
| Draft | `packages/ai/src/storyDraft/` (`askStoryDraft`) | At least three cards in the plan (the author's own, or from a storyline they picked), or page ideas they chose to use (`hasDraftStart`, SS-244); otherwise no call (never a book from a prompt). Everything it would send is checked locally first. Up to 2 calls through the one client (the second also when moderation stops the first: one page is enough to lose a whole book, and the second is moderated too): level, flags (`ai-helpers`, `ai-page-draft`), quota (5 units), moderation, AI-use log (feature `story_draft`) |
| Check | `checkStoryDraft` | One labelled line ("P8: ...") for each page asked for, each held to the page draft check. A bad page is left out and named on the screen; under three quarters of the pages, the whole answer is thrown away |
| Choice | `apps/web/components/planner/StoryDraft.tsx` | Two cards that say what each way does; neither is picked for the author, and the picked one stays marked (SS-244). Nothing starts until "Write my pages". Without enough story for a draft it says so and links to the storylines or the plot board |
| From the page ideas | `apps/web/components/planner/PageIdeas.tsx` | Ideas on offer can be used and written from in the same tap ("Use these ideas and write my pages"), or used as notes only. Both are the author's choice (SS-247) |
| From a page | `apps/web/components/editor/WriteEmptyPages.tsx` | A page with no words offers "Write my empty pages" to whoever may have it drafted, when the plan has enough story. While it runs, any empty page open in the tab is locked, so nothing typed is replaced; its words then appear there, also when the author moved to another page meanwhile (`lib/storyDraft/run.ts`, `useDraftedWords`) |
| Save | `addStoryDraftPage` | One save per page. It never writes over words already on a page, needs a story draft of this book from the last 24 hours, and logs `draft_kept` on each page that gets words. A page that can't be saved stays empty and is named on the screen |
| Label | `getPageDraftState` | A page that got drafted words says so above the editor, with the "AI helper" label, also after the author changes them |
| Undo (SS-248) | `undoStoryDraftPage`, `apps/web/components/editor/DraftedWords.tsx` | "Undo the AI words" takes the page back to having no words, whatever the author changed since; what it had is always kept in its [earlier versions](version-history.md). For whoever may write the page, also with AI switched off. Only while the last draft kept on the page is a story draft: a page draft joins the author's own words. `page.words_draft` says which it was; undoing clears it, which ends the label and the credit (`draftUndone`; the log rows stay). Each earlier version keeps its own, so they come and go with the words |

**Live test.** `packages/ai/eval/storyDraft/live.ts`, run as for page drafts. Results: [`summary.json`](../packages/ai/eval/storyDraft/results/summary.json).

**Credit.** The same as page drafts: [the credit for drafted words](#credit-for-drafted-words-ss-240).

**Fails closed today**, exactly as page drafts do, and behind the same flags.

## Enabling the first provider

For production this is the only way (demo mode never applies there).

1. The founder signs the vendor's terms and DPA (no training, minimal or zero retention, use with minors permitted; Legal Workplan §2.4 and §2.8, SS-116).
2. A PR records them in `vendorTerms` (`packages/ai/src/providers.ts`) with the date, and adds the provider to that environment's `AI_ENABLED_PROVIDERS` in `wrangler.jsonc`.
3. Store the provider key in the gateway (BYOK, AI Gateway → the gateway → Provider keys), per environment. Never in the repo or a Worker secret.
4. Create a gateway token (AI Gateway → Authentication), and set it with the account ID as the Worker secrets above.
