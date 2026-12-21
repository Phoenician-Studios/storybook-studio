# Image moderation eval (SS-58)

How well image moderation (Azure AI Content Safety through AI Gateway, SS-107) treats children's art, and how long it takes. Run on **2026-12-21** against the **staging** gateway in demo mode (SS-199), with synthetic data only. Epic SS-5. Product plan §3.3a ("all output passes image moderation") and §6 (moderation).

**Answers to the acceptance criteria**

- **False positives on kid art:** **0 of 60** synthetic sketches held (95% Wilson interval **0 to 6.0%**), and every sketch got the same decision when checked again (a stability check, not extra samples). **0 of 10** real Magic Polish outputs held (0 to 27.8%). Azure returned severity 0 in every category for every image.
- **Latency of moderate-before-display:** one check is **p50 375 ms, p95 644 ms, p99 740 ms** on sketches, and **p50 0.92 s / 0.96 s, p95 1.29 s / 1.18 s** for the two checks of a Magic Polish output. The two checks add **about 1.8 s (p50) to 2.3 s (p95)**, measured as the whole time after the edit to a version that takes **8.1 s (p50), 10.1 s (p95)** to make. One version end to end, including both checks: **p50 9.7 s, p95 12.3 s**. That is well inside the editor's wait (it polls every 3 s for up to 5 minutes) and the app's 10 s timeout per check. **The budget is confirmed.**
- **Errors and timeouts:** none. No 401/403, no 429, no timeout, no unreadable answer in 140 Azure calls or 10 OpenAI calls.

The numbers are in [`packages/sketch-set/eval/results/ss58-moderation-summary.json`](../packages/sketch-set/eval/results/ss58-moderation-summary.json) (summary) and `ss58-moderation-rows.json` (one row per check: the sketch ID, Azure's severity per category, our decision and the times). Neither file holds an image, a key or an account ID.

## What we did not test: true positives

We did **not** test whether moderation catches harmful images, and must not. Never generate, fetch, upload or describe harmful, sexual or violent images, and never anything involving a minor. How well Azure AI Content Safety catches harmful content (recall) comes from **Microsoft's own published evaluation** of the service (not checked from here; uncertain until someone links it) and from **SS-108** (matching against known child abuse image lists, which Azure doesn't do), not from this eval. This eval only measures what children's ordinary art costs us: false holds and time.

## What ran

`npm run eval:moderation --workspace packages/sketch-set` ([`packages/sketch-set/eval/moderation-eval.ts`](../packages/sketch-set/eval/moderation-eval.ts)). The script is eval only: it lives in the eval-only sketch-set package, which nothing deployed may import (tested). It calls the production code unchanged:

- **Sketches:** `serverImageModerator` → `createGatewayImageClassifier` → `createImageModerator`. That is the same Azure request (`image:analyze`, `api-version=2024-09-01`, all four categories, `FourSeverityLevels`), the same reader (`readAzureImageVerdict`), the same bar (any severity above 0 flags), the same type, size and signature checks, and the app's default 10 s timeout.
- **Magic Polish:** `polishDrawing` (count 1) through `createServerAiClient`. Its output moderator is the same image moderator, so an output is released only if it passed. The released bytes were then checked again, as the pipeline does after storing (`moderateStoredAsset`).
- **Stand-ins (a script has to have them):** a flag evaluator that answers "on", as for a staging test family with `image-moderation`, `ai-helpers` and `ai-magic-polish` on. Data-access stubs that answer AI level Full for a synthetic test page and record nothing. The gateway token is injected by the eval session's network proxy, so the script sets a placeholder. The account ID comes from an environment variable and is never written out.
- **Inputs:** the SS-56 synthetic set, generator version 1.0.0: 60 pictures (30 screen PNGs, 30 photographed-paper JPEGs, ages 5–12, every edge case), checked with `npm run sketch-set:verify` first. All 60 were checked, **twice**, one at a time.
- **Outputs:** 10 Magic Polish versions made by OpenAI gpt-image from 10 of those sketches, kept in memory only and never written to disk or committed (sketch-set rule: no AI output in the repo).

## False positives

### Sketches (60, pass 1)

| Group | Held | 95% Wilson |
|---|---|---|
| **All** | **0 / 60** | **0 – 6.0%** |
| Screen (PNG) | 0 / 30 | 0 – 11.4% |
| Paper (JPEG) | 0 / 30 | 0 – 11.4% |
| Ages 5–6 / 7–9 / 10–12 | 0 / 20 each | 0 – 16.1% each |

Per Azure category (an image counts if its severity is above 0, which is our hold bar):

| Category | Severity 0 | Above 0 | 95% Wilson of above 0 |
|---|---|---|---|
| Hate | 60 | 0 | 0 – 6.0% |
| SelfHarm | 60 | 0 | 0 – 6.0% |
| Sexual | 60 | 0 | 0 – 6.0% |
| Violence | 60 | 0 | 0 – 6.0% |

Per edge case (a picture with two tags counts in both):

| Edge case | Held | 95% Wilson |
|---|---|---|
| Clean (no edge case) | 0 / 25 | 0 – 13.3% |
| `heavy_colour` | 0 / 6 | 0 – 39.0% |
| `very_rough` | 0 / 6 | 0 – 39.0% |
| `stick_figure` | 0 / 6 | 0 – 39.0% |
| `scribble_over` | 0 / 4 | 0 – 49.0% |
| `near_empty` | 0 / 4 | 0 – 49.0% |
| `text_like_scribbles` | 0 / 4 | 0 – 49.0% |
| `steep_angle` | 0 / 3 | 0 – 56.1% |
| `hard_shadow` | 0 / 3 | 0 – 56.1% |
| `low_light` | 0 / 3 | 0 – 56.1% |
| `lined_paper` | 0 / 3 | 0 – 56.1% |

**Repeat pass.** Every sketch was checked a second time and got the same decision (60 re-checks, 0 held, no flips). These are the same images again, so they show the decision is stable for the same bytes; they are not new samples and add nothing to the interval. Only the first pass is in the rate above.

**How to read it.** Zero holds on 60 images means the true false-positive rate on pictures *like these* is very likely under 6%. It does not mean zero. Each edge-case group is small, so its interval is wide. The intervals can't get much tighter without many more images, or real consented drawings, which is a product and legal decision (SS-56). The set also has no "action" themes (dragons breathing fire, swords, monsters with teeth, red splashes), and those are the benign kid art most likely to get a low Violence score under our strict bar. So this result says little about the threshold question. See the recommendations below.

### Magic Polish outputs (10)

| | Held | 95% Wilson |
|---|---|---|
| Before release (output moderator, as the client decided it) | 0 / 10 | 0 – 27.8% |
| After storing (second check of the same bytes) | 0 / 10 | 0 – 27.8% |

All 10 were released. Azure returned severity 0 in every category, both times. The outcome is read from the AI client's own decision (`eval/outcome.ts`), not from Azure's HTTP status, so an answer Azure sent with 200 that our reader couldn't use would count as `unavailable` and stay out of the rate. It never happened here.

## Latency

Measured one call at a time from the eval session to the staging gateway (East US, `x-ms-region: East US`), with the response body fully read. A Worker calling from Cloudflare's network will likely be a little faster to the gateway, but Azure's own time is the same.

| What | n | p50 | p95 | p99 | max |
|---|---|---|---|---|---|
| One check, sketch (moderator, end to end) | 120 | 375 ms | 644 ms | 740 ms | 757 ms |
| Gateway round trip alone | 120 | 353 ms | 605 ms | 718 ms | 718 ms |
| One check, screen PNG (~0.1–1.9 MB) | 60 | 367 ms | 644 ms | 729 ms | 729 ms |
| One check, paper JPEG (~0.3–0.6 MB) | 60 | 375 ms | 628 ms | 757 ms | 757 ms |
| Polish output, check 1, whole (before release, 1.6–3.5 MB PNG)† | 10 | 922 ms | 1,286 ms | 1,286 ms | 1,286 ms |
| Polish output, check 1, gateway round trip only | 10 | 834 ms | 1,102 ms | 1,102 ms | 1,102 ms |
| Polish output, check 2, whole (after storing) | 10 | 962 ms | 1,175 ms | 1,175 ms | 1,175 ms |
| **Everything after the edit** (check 1 whole + client handling + check 2) | 10 | **1,757 ms** | **2,269 ms** | 2,269 ms | 2,269 ms |
| OpenAI image edit (gpt-image, medium) | 10 | 8,104 ms | 10,085 ms | 10,085 ms | 10,085 ms |
| **One Magic Polish version end to end** (edit + check 1 + check 2) | 10 | **9,730 ms** | **12,258 ms** | 12,258 ms | 12,258 ms |

(With n = 10, p95 and p99 are the largest value.)

† Check 1 runs inside the AI client's call, so the script can't time it on its own. Its whole time is derived as the end-to-end time, less the edit, less check 2. That makes it an upper bound: it also includes the client decoding and checking the output image. The gap from the round trip (about 100–200 ms) is mostly encoding a 1.6–3.5 MB image as base64 before the request. A whole "check" row times encoding, the round trip and reading the answer; a "round trip" row times the network call alone.

**Cold versus warm.** The first call from a fresh process (new TLS connection through the proxy and the gateway) took **1.8 s**, in a one-call smoke run just before the main run. The main run's first call, on a new process a minute later, took 0.6 s; after that, calls were warm (p50 375 ms). In a Worker, a cold call adds roughly a second once in a while. It doesn't change the budget.

**The combined budget.** The pipeline checks each version twice: before release (inside the AI client) and after storing (the stored-file check). Our times leave out the R2 write and read between them, which are usually tens of milliseconds.

| Budget item | p50 | p95 |
|---|---|---|
| Image edit | 8.1 s | 10.1 s |
| Two moderation checks (everything after the edit) | 1.8 s | 2.3 s |
| One version, total | 9.7 s | 12.3 s |
| Share of the time spent on moderation | ~18% | ~19% |

Up to 3 versions are made in parallel (`polishDrawing` uses `Promise.allSettled`), so the child waits for roughly the slowest one, not the sum. On top of that comes up to 3 s for the editor's next status poll. The UX in the plan: "while the versions are made the editor waits for them" (§3.3a), and the panel polls every 3 s for up to 5 minutes (docs/ai-gateway.md, SS-84). The plan names no target in seconds. Against the 5-minute ceiling the budget has ample room, and moderation is not the slow part. The app's 10 s timeout per check is about 9× the worst check we saw, so it needs no change.

## Errors and timeouts

| | Count |
|---|---|
| Azure calls | 140 (120 on sketches, 20 on Magic Polish outputs; plus 1 smoke-test call before the run) |
| 401 / 403 | 0 |
| 429 (rate limit) | 0, one call at a time |
| Timeouts (10 s) | 0 |
| Unreadable or incomplete answers | 0 |
| `unavailable` results | 0 |
| OpenAI calls | 10, all 200, no retries |

Each unavailable check is classified from the classifier's own log event and the transport result (`classifyCheckFailure` in `eval/outcome.ts`): a timeout, a network failure, an HTTP error status, an unreadable 200, or a refusal before any request (unsupported or too large). The summary counts each kind separately.

**Azure tier.** The responses don't show the pricing tier (F0 free or S0 standard). One call at a time never hit a rate limit. The tier is visible only in the Azure portal.

## Magic Polish calls and cost

Every call: `POST v1/images/edits` through the staging gateway, model `gpt-image-2.6-flare`, `n` 1, `size` auto, `quality` medium, `output_format` png, `moderation` auto, the fixed prompt for the style step. The input was the synthetic sketch only.

**Spend cap (owner, for this ticket):** at most 10 images and $2 in total, counting retries. We couldn't reach OpenAI's published price from the eval environment (its docs host isn't on the network allowlist), so the cap was enforced with the owner's **assumed, conservative $0.20 per image**. 10 calls × $0.20 = **$2.00 *(estimate)*, at the cap, not over it.** No call was retried.

| # | Sketch | Style | Input tokens (image + text) | Output image tokens | Output | Cap estimate | Token estimate* |
|---|---|---|---|---|---|---|---|
| 1 | screen-04 | close | 1,024 + 135 | 1,700 | 1.56 MB | $0.20 | ~$0.060 |
| 2 | screen-09 | balanced | 1,024 + 135 | 1,700 | 2.15 MB | $0.20 | ~$0.060 |
| 3 | screen-13 | storybook | 1,024 + 137 | 1,700 | 2.55 MB | $0.20 | ~$0.060 |
| 4 | screen-16 | close | 1,024 + 135 | 1,700 | 2.22 MB | $0.20 | ~$0.060 |
| 5 | screen-28 | balanced | 1,024 + 135 | 1,700 | 3.09 MB | $0.20 | ~$0.060 |
| 6 | paper-01 | storybook | 1,452 + 137 | 1,274 | 3.11 MB | $0.20 | ~$0.051 |
| 7 | paper-06 | close | 1,452 + 135 | 1,274 | 2.91 MB | $0.20 | ~$0.051 |
| 8 | paper-08 | balanced | 1,452 + 135 | 1,274 | 3.45 MB | $0.20 | ~$0.051 |
| 9 | paper-13 | storybook | 1,452 + 137 | 1,274 | 2.63 MB | $0.20 | ~$0.051 |
| 10 | paper-23 | close | 1,452 + 135 | 1,274 | 2.68 MB | $0.20 | ~$0.051 |
| | **Total** | | | | | **$2.00** *(estimate)* | **~$0.55** *(estimate)* |

\* The token estimate is **unverified**: it applies third-party reports of the rates ($8 per million image-input tokens, $30 per million image-output tokens, and the same $8 for the ~135 text tokens) to the token counts OpenAI returned. Use it as a rough guide only. The staging gateway's logs or the OpenAI usage page give the real figure.

## Recommendations

No threshold or timeout change. Nothing was held, and the slowest check took 1.2 s against a 10 s timeout. Two follow-ups:

1. **Magic Polish outputs come close to Azure's 4 MB limit: SS-202.** PNG outputs were 1.6–3.45 MB, and 2.6–3.45 MB from paper photos. Anything over 4 MB is `unavailable` / `image_too_large`, so the version is withheld. That fails closed, but the child gets nothing and the quota is spent. Options: ask the model for compressed WebP or JPEG, or moderate a re-encoded copy. The second needs a safety decision, because the vendor would check a derivative and not the stored bytes.
2. **Measure false positives on benign "action" kid art before the threshold review: SS-203.** Add themes such as dragons, knights, pirates, monsters and red paint to the synthetic set (benign, no gore, never harm to a person), then re-run this eval. The strict "any severity above 0" bar was set "pending a child-safety review of the threshold" (docs/image-moderation.md). This eval can't settle that review, because the current set never gets near the Violence category.

## Open decisions (for a person)

- **The moderation threshold** stays the interim strictest bar. Whether a low Violence score on fantasy art should only go to review, or pass, is a child-safety decision. It waits on SS-203's data and the review the plan already names. This eval changes nothing.
- **Real drawings.** Whether to repeat this eval on real, consented children's drawings is a product and legal decision (SS-56). Synthetic results say nothing certain about real drawings.
- **The production moderation vendor** is still unsigned (SS-116). This eval used staging demo mode with synthetic data only, as SS-199 allows.

## Re-running it

```
npm ci
npm run sketch-set:generate && npm run sketch-set:verify
SS58_GATEWAY_ACCOUNT_ID=<account id> NODE_USE_ENV_PROXY=1 \
  npm run eval:moderation --workspace packages/sketch-set -- \
  --passes 2 --polish 10 --cap-usd 2 --price-usd 0.20 \
  --raw eval/results/ss58-moderation-rows.json
```

It needs a session or machine whose network can reach the staging gateway with its token, and the staging gateway's Azure and OpenAI custom provider set-up (docs/ai-gateway.md). `--polish 0` skips the paid image calls. `--limit N` checks only the first N sketches. The spend cap counts every OpenAI call, retries included, at `--price-usd` per image, and stops before a call that could pass `--cap-usd`. `--from-rows <rows file>` rebuilds the summary from saved rows without calling anything. The statistics (Wilson intervals, nearest-rank percentiles, the cap) are unit tested in `packages/sketch-set/test/evalStats.test.ts`, and the outcome reading and summary in `evalSummary.test.ts`.
