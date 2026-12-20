# packages/ai/CLAUDE.md

The one server-side AI client (SS-34): every AI provider call in the product goes through `createAiClient(...).run()`, and through Cloudflare AI Gateway. The root `CLAUDE.md` AI rules apply here in full. Operations and the gateways: [docs/ai-gateway.md](../../docs/ai-gateway.md).

## Layout

| Path | What |
|---|---|
| `src/client.ts` | `createAiClient`: validate → config → provider allowlist → access check and AI level → rate limits → gateway call → moderation → AI-use log → labelled output. Fails closed at every step |
| `src/features.ts` | The closed list of AI features, the AI level each needs (Off / Light / Full), its output kind and rate-limit cost |
| `src/providers.ts` | The vendor registry (terms status per vendor), `isProviderEnabled` (signed and on `AI_ENABLED_PROVIDERS`) and `isProviderAllowed`, the check every caller uses: signed and allowlisted, or (SS-199) unsigned in dev or staging demo mode and on `AI_DEMO_PROVIDERS`. All vendors are unsigned (SS-116), so only demo mode reaches any |
| `src/config.ts` | `readAiGatewayConfig(env)`: the gateway per environment; null (refuse everything) when anything is missing. `demoProviders` is read in dev and staging only, always empty in production (SS-199) |
| `src/gateway.ts` | The gateway URL and headers. Payload logging off, cache skipped, metadata = the feature name only. The only file that names the gateway host |
| `src/access.ts` | `createAiAccessCheck` (SS-36): the `AiAccessCheck` every endpoint uses. The child's AI level from D1 (`getAiLevelForPage`), and the `ai-helpers` kill switch and the feature's flag (`aiFeatureFlags`), which can only turn AI off. Any failure refuses. See [docs/feature-flags.md](../../docs/feature-flags.md) |
| `src/hooks.ts` | The plug points: `AiAccessCheck` and `AiUseRecorder` (SS-82), `AiModerator` and `AiFlagRecorder` (SS-159), `AiRateLimiter` (D1: `consumeAiQuota`). Defaults deny, block and refuse |
| `src/moderation/` | AI text moderation (SS-159): `createTextModerator` (local checks, then the optional classifier), `scanText`, the word list and the categories, re-exported from `@storybook-studio/text-scan` (moved there in SS-106 so story-text filters share them; personal information and the word list, linear-time, no backtracking regexes), `createGatewayTextClassifier` (null until a vendor is signed) and the safe fallbacks. See [docs/ai-gateway.md](../../docs/ai-gateway.md#moderation-of-ai-text-ss-159) |
| `src/moderation/image/` | Image moderation (SS-107): `createImageModerator` (signed vendor, the `image-moderation` flag, PNG/JPEG/WebP up to 4 MB, else `unavailable`, never a pass), `createGatewayImageClassifier` (Azure AI Content Safety through an AI Gateway custom provider; null until signed and allowlisted), the Azure request and reader, and `createOutputModerator` (AI images to the image moderator). See [docs/image-moderation.md](../../docs/image-moderation.md) |
| `src/speech/` | Voice typing (SS-72): `createSpeechToText` (a signed vendor and the `voice-to-text` flag, a 16 kHz mono WAV of up to 60 seconds, else `unavailable` or `rejected`), `createGatewaySpeechTranscriber` (Azure AI Speech through an AI Gateway custom provider; null until signed and allowlisted) and the Azure adapter, which calls the real-time path only and refuses batch transcription and Custom Speech (`isRealTimeSpeechPath`). Not an AI helper: no AI level, kill switch or quota (user decision 2026-12-19). `serverSpeechToText` (wiring.ts) builds it. See [docs/voice-typing.md](../../docs/voice-typing.md) |
| `src/wordHelper/` | The word helper (SS-78): `askWordHelper` (spelling or "a stronger word"; the child's words checked locally first, then up to 2 calls through the client, each output kept only if `checkWordSuggestions` passes it: at most three `their word => one word` lines for words on the page, a respelling for spelling), and the Anthropic request and reader. Offers only; nothing here applies one. See [docs/word-helper-read-back.md](../../docs/word-helper-read-back.md) |
| `src/readAloud/` | Read-back (SS-78): `readPageAloud` (the page's words checked locally at the bar for AI output, then one call through the client) and the Azure AI Speech text-to-speech adapter (`azure-speech-tts`, its own gateway custom provider): our fixed SSML around the words (`readAloudSsml`), the real-time synthesis path only (`isRealTimeSynthesisPath`; never batch synthesis, long audio or a custom voice) and an MP3 reader. An AI helper: level, flags, quota and the AI-use log apply. The audio is never stored |
| `src/wiring.ts` | `createServerAiClient` (SS-82): the client with the D1 access check (level and scope), D1 quota (`d1RateLimiter`) and the text moderator and moderation-flag record (`d1FlagRecorder`, SS-159), and the per-book AI-use log (`d1UseRecorder`), from data-access functions the boundary binds to the session. `apps/web/lib/ai/server.ts` (`aiClientFor`) is its one caller in the app. `aiHelperOpen` (SS-78): whether a helper is switched on for a family (signed and allowlisted vendor, kill switch, its flag), for hiding a control only |
| `src/rateLimits.ts` | The fail-closed limiter check, and `bindingRateLimiter` (the Workers binding option, not wired). The limits live with the D1 counter (`aiQuotaLimits`) |
| `src/storyCoach/` | Story Coach (SS-77): `askStoryCoach` (the child's words checked locally first, then up to 3 calls through the client, each output kept only if `checkCoachQuestion` passes it, else the fixed fallback question), the question-only check, and the Anthropic Messages request and reader. See [docs/ai-gateway.md](../../docs/ai-gateway.md#story-coach-the-question-coach-ss-77) |
| `src/parentWritingHelp/` | Parent-mode writing help (SS-80): `askParentWritingHelp` (structure, rhyme or editing on one page or a passage of it; the words checked locally first, then up to 3 calls through the client, each output kept only if `checkWritingSuggestions` passes it: 1 to 3 short items tied to the passage, never pages), and the Anthropic request and reader. The access check refuses it for any call carrying a child. See [docs/ai-gateway.md](../../docs/ai-gateway.md#parent-mode-writing-help-ss-80) |
| `src/labels.ts` | The label and provenance on every output ("AI helper" / "A computer helped with this.", "Computer voice" for read-aloud) |
| `src/errors.ts` | Typed errors with fixed reason codes. Boundaries map them to a generic response |
| `test/no-browser-ai.test.ts` | The guard: no AI host outside this package, no AI SDKs, no client component importing this package |

## Rules

- **Server only.** Never import this package from a `"use client"` file or `apps/web/components/`. Never add an AI SDK; call the gateway with `fetch` here. The guard test fails otherwise.
- **Every call starts from the child's own input** (`childInput`: their words or their drawing). No feature builds a request from nothing.
- **A new vendor** needs signed terms first (no training, minimal retention, minors permitted, DPA: Legal Workplan §2.4 and §2.8, SS-116). Record them in `vendorTerms` with the date, in a PR that cites the agreement, then add the provider to that environment's `AI_ENABLED_PROVIDERS`. Both gates are required. Store its key in AI Gateway (BYOK), never in the repo or a Worker.
- **Demo mode (SS-199, owner decision 2026-12-20)** is the one exception: in dev and staging only, an unsigned provider on `AI_DEMO_PROVIDERS` may be called, with synthetic data and test accounts only. Never make production read the demo list, never add production to `demoEnvironments`, and always check with `isProviderAllowed`, never `isProviderEnabled` alone or a set lookup. Every other gate (level, flags, quota, moderation, labels, AI-use log) stays on. `aiDemoMode(env)` turns on the "Demo: synthetic data only" notice.
- **A new feature** also needs a rollout flag in `packages/flags` and in `aiFeatureFlags` (the compiler enforces the second).
- **A new feature** goes in `aiFeatures` with its minimum AI level, output kind and cost, and tests in `test/config.test.ts`. Its adapter builds the provider body from `childInput` and reads the response (`readOutput`).
- **Never log content.** Log the feature, provider, model, refusal reason, block category and error class names only. No family, child, book or page IDs in logs or gateway metadata.
- **Fail closed.** A missing config, limiter, access check, moderator, flag record or AI-use log refuses or withholds; never add a default that allows.
- **Moderation never stores or logs the output.** A flag holds the category, feature, page and time. A word-list change comes with a test of synthetic sentences in `test/moderation.test.ts`; a new regex must not be able to backtrack (no nested or overlapping repetition over the whole text).
- **Audio is only read-back, and only the child's own words.** The client refuses an SSML body that isn't exactly `readAloudSsml(childInput.text)` or a path that isn't the real-time one, and the output moderator checks those words before the audio is released. Never add batch synthesis, a custom or cloned voice, or anything that keeps text or audio at the vendor.
- **Label everything.** Callers show `label` with the output and keep `provenance` with it (C2PA and the print credit page build on it, SS-117).
- The boundary builds `AiCallContext` from the verified session (`currentChild()` / `currentParent()`) and the loaded book, never from client input. The access check refuses a context whose family, book or child differs from what D1 gives the page.
- **Every endpoint uses `createServerAiClient`** (through `aiClientFor` in apps/web). Never build `createAiClient` with hand-made hooks in app code.

## Commands (run from the repo root)

| Task | Command |
|---|---|
| Tests (including the browser guard) | `npm test` (or `npm test --workspace packages/ai`) |
| Lint / typecheck | `npm run lint` / `npm run typecheck` |
