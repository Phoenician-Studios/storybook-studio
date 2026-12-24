import { Notice } from "@/components/ui/Notice";
import { TextLink } from "@/components/ui/TextLink";

/** The level is one switch and the family's AI helpers consent is the other: without it no helper runs (SS-220). */
export function AiConsentNotice() {
  return (
    <Notice tone="warning" as="div">
      <span className="font-strong">One more switch for Light and Full.</span> The AI helpers stay off for the whole family until you
      turn on “AI helpers” under Privacy and sharing.{" "}
      <TextLink href="/settings/consent#privacy" className="underline">
        Go to Privacy and sharing
      </TextLink>
    </Notice>
  );
}
