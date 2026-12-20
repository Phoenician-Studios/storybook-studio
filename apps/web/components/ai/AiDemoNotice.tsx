import { Notice } from "@/components/ui/Notice";

/**
 * "Demo: synthetic data only" (SS-199, owner decision 2026-12-20). Shown on
 * the screens that call an AI feature while the Worker is in AI demo mode:
 * dev or staging, with an AI vendor whose terms aren't signed yet on the demo
 * list. The server decides (`aiDemoModeOn`); production never shows it,
 * because production never reaches such a vendor.
 *
 * Built from `Notice`, so it takes the skin of the screen it sits on (kid in
 * the editor, grown-up on parent screens, docs/skins.md). Icon plus words,
 * never colour alone; plain, short and large enough to read on a kid screen.
 */
export function AiDemoNotice({ className }: { className?: string }) {
  return (
    <Notice tone="warning" as="div" role="note" aria-label="Demo: synthetic data only" data-testid="ai-demo-notice" className={className}>
      <p className="flex items-center gap-2 text-[18px] font-strong">
        <FlaskIcon />
        <span>Demo: synthetic data only</span>
      </p>
      <p className="mt-1 text-[16px]">This is a test copy. Use made-up drawings, words and names, never a real child’s.</p>
    </Notice>
  );
}

function FlaskIcon() {
  return (
    <svg width={22} height={22} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M9 3h6M10 3v6l-5 9a2 2 0 0 0 1.7 3h10.6a2 2 0 0 0 1.7-3l-5-9V3" />
      <path d="M7.5 15h9" />
    </svg>
  );
}
