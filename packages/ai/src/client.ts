import { createLogger, errorName, type Logger } from "@storybook-studio/observability";
import { z } from "zod";
import type { AiGatewayConfig } from "./config";
import { AiOutputBlockedError, AiProviderError, AiRefusedError, AiUseLogError } from "./errors";
import { aiFeatures, aiFeatureSpecs, aiLevelAllows } from "./features";
import { buildGatewayRequest, isSafeProviderPath } from "./gateway";
import type {
  AiAccessCheck,
  AiCallContext,
  AiFlagRecorder,
  AiModerator,
  AiOutputContent,
  AiRateLimiter,
  AiUseRecorder,
} from "./hooks";
import { aiOutputLabel, type AiOutputLabel, type AiProvenance } from "./labels";
import { safeTextFallback } from "./moderation/fallbacks";
import type { ImageModerationNote } from "./moderation/image/categories";
import { isDemoProvider, isProviderAllowed, vendorTerms, type AiProviderId, type VendorTerms } from "./providers";
import { withinRateLimits } from "./rateLimits";
import { isRealTimeSynthesisPath, readAloudSsml } from "./readAloud/azure";
import { magicPolishAdapterFor } from "./magicPolish/adapters";
import { isAcceptedImage } from "./magicPolish/image";
import type { MagicPolishForm } from "./magicPolish/provider";
import { isOwnPagePictureCall } from "./pagePicture/openai";

// The one AI client (SS-34). Every AI call in the product goes through
// `AiClient.run`, on the server, and through AI Gateway. In order:
//
//   1. validate the request: a known feature, the child's own input, a
//      provider path (never a URL). Read-back (SS-78) is the one call whose
//      body isn't JSON: it must be exactly our SSML around the child's own
//      words, on the real-time synthesis path, so the audio can only say
//      the words the moderator checks (step 7). Magic Polish (SS-83) is the
//      one call with a multipart form: the child's drawing as the only file
//      and its adapter's fixed fields (one of our prompts, never typed text).
//      A page picture (SS-237) starts from the page's words: the prompt must
//      be exactly ours around them, as JSON, or as a form whose one file is a
//      picture the book already shows;
//   2. refuse if this Worker has no gateway config (local, or secrets unset);
//   3. refuse a provider that isn't on the allowlist with signed terms;
//   4. the access check (SS-82: consent and the child's AI level from D1),
//      then the AI level against the feature, here as well;
//   5. per-child and per-family rate limits;
//   6. call the gateway (payload logging off, cache skipped);
//   7. moderate the output (SS-159). A flagged output is dropped: the flag
//      is recorded for the admin review queue (category, feature, page,
//      time; never content) and a text feature gets its safe fallback
//      instead; anything else is withheld. A moderator that can't check the
//      output, or throws, withholds it (fail closed);
//   8. write the per-book AI-use log (feature, page, model, time), for a
//      replaced output too, since the model was called; if that fails, the
//      output is withheld;
//   9. return the output with its label and provenance, or the fallback.
//
// Nothing here logs content, prompts, outputs or IDs: only the feature,
// provider, model, refusal reason or block category, and error class names.

/** The gateway timeout for one image: a Magic Polish edit or a page picture (SS-237). */
export const magicPolishTimeoutMs = 120_000;
/** The gateway timeout for one page plan (SS-234): up to 24 ideas in one answer. */
export const pageIdeasTimeoutMs = 60_000;
/** The gateway timeout for one story draft (SS-238): the words for up to 24 pages in one answer. */
export const storyDraftTimeoutMs = 90_000;

const opaqueId = z.string().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/);

/** The child's own input every AI call starts from (CLAUDE.md: no "generate a book from a prompt"). */
export const childInputSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().max(5000).refine((t) => t.trim().length > 0) }).strict(),
  z.object({ kind: z.literal("drawing"), assetId: opaqueId }).strict(),
]);
export type ChildInput = z.infer<typeof childInputSchema>;

const requestSchema = z
  .object({
    context: z
      .object({
        feature: z.enum(aiFeatures),
        familyId: opaqueId,
        childProfileId: opaqueId.nullable(),
        bookId: opaqueId,
        pageId: opaqueId,
      })
      .strict(),
    childInput: childInputSchema,
    provider: z.string().min(1).max(64),
    model: z.string().min(1).max(128).regex(/^[A-Za-z0-9._:@/-]+$/),
    path: z.string().min(1).max(256).refine(isSafeProviderPath),
    body: z.record(z.string(), z.unknown()),
    rawBody: z
      .object({ contentType: z.literal("application/ssml+xml"), text: z.string().min(1).max(20_000) })
      .strict()
      .optional(),
  })
  .strict();

export interface AiRunRequest {
  readonly context: AiCallContext;
  /** The child's drawing or words the call works from. Required. */
  readonly childInput: ChildInput;
  readonly provider: string;
  readonly model: string;
  /** The provider API path under the gateway, e.g. "v1/messages". */
  readonly path: string;
  /** The provider request body, built by the feature from `childInput`. `{}` when `rawBody` is sent. */
  readonly body: Readonly<Record<string, unknown>>;
  /**
   * Read-back only (SS-78): the SSML sent in place of the JSON body. Must be
   * exactly `readAloudSsml(childInput.text)`; anything else is refused.
   */
  readonly rawBody?: { readonly contentType: "application/ssml+xml"; readonly text: string };
  /**
   * Magic Polish only (SS-83): the multipart form sent in place of the JSON
   * body: the child's drawing and the provider adapter's fixed fields. Must
   * be one its adapter built (`isOwnForm`); anything else is refused. A page
   * picture (SS-237) sends one only with an earlier picture of the same book.
   */
  readonly form?: MagicPolishForm;
  /** Reads the provider's response into content. Supplied by the feature's adapter. */
  readonly readOutput: (response: Response) => Promise<AiOutputContent>;
}

export type LabeledAiOutput =
  /** The model's output, moderated and allowed. Show `label` with it and keep `provenance`. */
  | {
      readonly outcome: "released";
      readonly content: AiOutputContent;
      readonly label: AiOutputLabel;
      readonly provenance: AiProvenance;
      /** Moderation passed this image with a note for the parent (SS-205). Store it with the image. */
      readonly imageNote?: ImageModerationNote;
    }
  /**
   * Moderation dropped the model's text and this fixed, safe fallback takes
   * its place (SS-159). Show it like any helper answer, with `label`; it has
   * no provenance because no model wrote it. Never tell the child why.
   */
  | {
      readonly outcome: "replaced";
      readonly content: { readonly kind: "text"; readonly text: string };
      readonly label: AiOutputLabel;
    };

export interface AiClientDeps {
  /** From `readAiGatewayConfig(env)`; null refuses every call. */
  readonly config: AiGatewayConfig | null;
  readonly accessCheck: AiAccessCheck;
  /** Per-family and per-child limits; null refuses every call. */
  readonly rateLimiter: AiRateLimiter | null;
  readonly moderator: AiModerator;
  /** Records a flagged output for the admin review queue (SS-110). A failure withholds the output. */
  readonly flagRecorder: AiFlagRecorder;
  readonly useRecorder: AiUseRecorder;
  readonly fetch?: typeof fetch;
  readonly now?: () => Date;
  readonly logger?: Logger;
  readonly timeoutMs?: number;
  /** For tests only; production always uses the committed registry. */
  readonly registry?: Readonly<Record<AiProviderId, VendorTerms>>;
}

export interface AiClient {
  run(request: AiRunRequest): Promise<LabeledAiOutput>;
}

export function createAiClient(deps: AiClientDeps): AiClient {
  const log = deps.logger ?? createLogger(console, { component: "ai" });
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => new Date());
  const timeoutMs = deps.timeoutMs ?? 30_000;
  // An image edit often takes longer than a text answer (SS-83); it runs in a
  // background job, never while a request waits.
  const longTimeouts: Readonly<Partial<Record<string, number>>> = { magic_polish: magicPolishTimeoutMs, page_picture: magicPolishTimeoutMs, page_ideas: pageIdeasTimeoutMs, storylines: pageIdeasTimeoutMs, story_draft: storyDraftTimeoutMs };
  const timeoutFor = (feature: string) => deps.timeoutMs ?? longTimeouts[feature] ?? timeoutMs;
  const registry = deps.registry ?? vendorTerms;

  function refuse(feature: string, reason: AiRefusedError["reason"]): never {
    log.log("warn", "ai.call.refused", { feature, reason });
    throw new AiRefusedError(reason);
  }

  function block(feature: string, category: string): never {
    log.log("warn", "ai.call.blocked", { feature, category });
    throw new AiOutputBlockedError(category);
  }

  return {
    async run(request) {
      const { readOutput, form, ...fields } = request;
      const parsed = requestSchema.safeParse(fields);
      if (!parsed.success || typeof readOutput !== "function") refuse("unknown", "invalid_request");
      const { context, childInput, provider, model, path, body, rawBody } = parsed.data;
      const feature = context.feature;
      // Speech says its input: only read-back sends SSML, and only our fixed
      // SSML around the child's own words, to the real-time synthesis path.
      if (feature === "read_aloud") {
        const spoken = childInput.kind === "text" ? readAloudSsml(childInput.text) : null;
        if (rawBody === undefined || spoken === null || rawBody.text !== spoken || !isRealTimeSynthesisPath(path) || Object.keys(body).length > 0) {
          refuse(feature, "invalid_request");
        }
      } else if (rawBody !== undefined) {
        refuse(feature, "invalid_request");
      }
      // Magic Polish works from the child's drawing only, with its adapter's
      // fixed form: no prompt anyone typed, no other file, no JSON body.
      if (feature === "magic_polish") {
        const adapter = magicPolishAdapterFor(provider);
        if (
          form === undefined ||
          adapter === null ||
          childInput.kind !== "drawing" ||
          path !== adapter.path ||
          model !== adapter.model ||
          Object.keys(body).length > 0 ||
          !isWellFormedForm(form) ||
          !adapter.isOwnForm(form, model)
        ) {
          refuse(feature, "invalid_request");
        }
      } else if (feature === "page_picture") {
        // From the page's own words only, inside our prompt.
        if (
          childInput.kind !== "text" ||
          (form !== undefined && !isWellFormedForm(form)) ||
          !isOwnPagePictureCall({ provider, model, path, body, ...(form === undefined ? {} : { form }) }, childInput.text)
        ) {
          refuse(feature, "invalid_request");
        }
      } else if (form !== undefined) {
        refuse(feature, "invalid_request");
      }

      const config = deps.config;
      if (config === null) refuse(feature, "not_configured");
      if (!isProviderAllowed(provider, config, registry)) refuse(feature, "provider_not_enabled");
      const providerId = provider as AiProviderId;

      let access;
      try {
        access = await deps.accessCheck.authorize(context);
      } catch (error) {
        log.log("error", "ai.access_check.failed", { feature, error: errorName(error) });
        refuse(feature, "access_denied");
      }
      if (!access.allowed) refuse(feature, "access_denied");
      if (!aiLevelAllows(access.aiLevel, feature)) refuse(feature, "ai_level_too_low");

      if (deps.rateLimiter === null) refuse(feature, "not_configured");
      if (!(await withinRateLimits(deps.rateLimiter, feature, context))) {
        refuse(feature, "rate_limited");
      }

      const contentType = form !== undefined ? "multipart/form-data" : (rawBody?.contentType ?? "application/json");
      const gateway = buildGatewayRequest(config, providerId, path, feature, {}, contentType);
      let content: AiOutputContent;
      try {
        const response = await doFetch(gateway.url, {
          method: "POST",
          headers: gateway.headers,
          body: form !== undefined ? formData(form) : rawBody === undefined ? JSON.stringify(body) : rawBody.text,
          signal: AbortSignal.timeout(timeoutFor(feature)),
        });
        if (!response.ok) {
          log.log("error", "ai.call.failed", { feature, provider: providerId, status: response.status });
          throw new AiProviderError(response.status);
        }
        content = await readOutput(response);
      } catch (error) {
        if (error instanceof AiProviderError) throw error;
        log.log("error", "ai.call.failed", { feature, provider: providerId, error: errorName(error) });
        throw new AiProviderError(null);
      }

      if (content.kind !== aiFeatureSpecs[feature].outputKind) block(feature, "unexpected_output_kind");

      let verdict;
      try {
        verdict = await deps.moderator.moderate(content, context, childInput);
      } catch (error) {
        log.log("error", "ai.moderation.failed", { feature, error: errorName(error) });
        block(feature, "moderation_unavailable");
      }
      if (verdict.decision === "block") block(feature, verdict.category);

      let fallback: string | null = null;
      if (verdict.decision === "flag") {
        log.log("warn", "ai.call.flagged", { feature, category: verdict.category, severity: verdict.severity, source: verdict.source });
        try {
          await deps.flagRecorder.record({ feature, pageId: context.pageId, category: verdict.category, at: now() });
        } catch (error) {
          log.log("error", "ai.moderation_flag.failed", { feature, error: errorName(error) });
          block(feature, "flag_record_failed");
        }
        fallback = content.kind === "text" ? safeTextFallback(feature) : null;
        if (fallback === null) block(feature, verdict.category);
      } else if (verdict.decision !== "allow") {
        block(feature, "unknown_verdict");
      }

      const at = now();
      try {
        await deps.useRecorder.record({
          feature,
          familyId: context.familyId,
          childProfileId: context.childProfileId,
          bookId: context.bookId,
          pageId: context.pageId,
          provider: providerId,
          model,
          at,
        });
      } catch (error) {
        log.log("error", "ai.use_log.failed", { feature, error: errorName(error) });
        throw new AiUseLogError();
      }

      if (fallback !== null) {
        log.log("info", "ai.call.replaced", { feature, provider: providerId, model, demo: isDemoProvider(providerId, config, registry) });
        return { outcome: "replaced", content: { kind: "text", text: fallback }, label: aiOutputLabel(feature) };
      }

      log.log("info", "ai.call.completed", { feature, provider: providerId, model, demo: isDemoProvider(providerId, config, registry) });
      return {
        outcome: "released",
        content,
        label: aiOutputLabel(feature),
        provenance: { feature, provider: providerId, model, generatedAt: at.toISOString() },
        ...(verdict.decision === "allow" && verdict.imageNote !== undefined ? { imageNote: verdict.imageNote } : {}),
      };
    },
  };
}

/** A form of plain string fields and one accepted image (bytes that are the type they claim, within the size limit). */
function isWellFormedForm(form: unknown): form is MagicPolishForm {
  if (typeof form !== "object" || form === null) return false;
  const { fields, image } = form as { fields?: unknown; image?: unknown };
  if (typeof fields !== "object" || fields === null || Array.isArray(fields)) return false;
  if (Object.values(fields).some((v) => typeof v !== "string")) return false;
  if (typeof image !== "object" || image === null) return false;
  const { bytes, contentType } = image as { bytes?: unknown; contentType?: unknown };
  return bytes instanceof Uint8Array && typeof contentType === "string" && isAcceptedImage(bytes, contentType);
}

const imageFileNames: Readonly<Record<string, string>> = { "image/png": "drawing.png", "image/jpeg": "drawing.jpg", "image/webp": "drawing.webp" };

/** The multipart body: the fixed fields, then the drawing as the one file. No name or ID in the file name. */
function formData(form: MagicPolishForm): FormData {
  const data = new FormData();
  for (const [name, value] of Object.entries(form.fields)) data.append(name, value);
  const bytes = new Uint8Array(form.image.bytes);
  data.append("image", new Blob([bytes], { type: form.image.contentType }), imageFileNames[form.image.contentType] ?? "drawing");
  return data;
}
