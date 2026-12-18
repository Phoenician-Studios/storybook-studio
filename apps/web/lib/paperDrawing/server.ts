import type { PaperDrawingProcessor } from "@storybook-studio/db/access";
import { createFlagEvaluatorFromEnv, flagshipProviderFromEnv } from "@storybook-studio/flags";
import { getBindings } from "@/lib/bindings";
import { createPaperDrawingProcessor } from "./processor";

// Whether photo upload of paper drawings (SS-74) is on for a family, and the
// processor when it is. Fails closed: off unless the Cloudflare Images
// binding (`IMAGES`) is bound in this Worker AND the `paper-drawing-upload`
// flag is on for the family. Neither is set anywhere yet. The flag must stay
// off until upload-time hash matching (SS-108) is live: the interim legal
// positions say photo upload doesn't launch before it.

/** Whether photo upload is open for this family (the book's family, never the actor's). */
export async function paperDrawingUploadsOpen(familyId: string): Promise<boolean> {
  return (await paperDrawingProcessorFor(familyId)) !== null;
}

/** The paper-drawing processor for this family (the book's), or null while upload is off for it. */
export async function paperDrawingProcessorFor(familyId: string): Promise<PaperDrawingProcessor | null> {
  const { images, flagSettings } = await getBindings();
  if (images === undefined) return null;
  const flags = await createFlagEvaluatorFromEnv(flagSettings, flagshipProviderFromEnv(flagSettings));
  if (!(await flags.isEnabled("paper-drawing-upload", familyId))) return null;
  return createPaperDrawingProcessor(images);
}
