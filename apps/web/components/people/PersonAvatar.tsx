import { ChildAvatar } from "@/components/children/ChildAvatar";

/** Someone who can work on a book, as the "Who's making it" page shows them (SS-231). */
export interface Maker {
  /** `parent:<id>` or `child:<id>`, as the page-credit form sends it. */
  readonly key: string;
  readonly kind: "parent" | "child";
  readonly id: string;
  readonly name: string;
  /** A child's preset animal; a grown-up has the same drawn face for everyone. */
  readonly avatar?: string;
}

function GrownUpAvatar({ size }: { readonly size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <circle cx="32" cy="32" r="32" className="fill-cover-sky" />
      <path d="M11 34C9 14 22 7 33 8c13 0 22 9 20 27l-5 6H15z" className="fill-cover-night" />
      <circle cx="32" cy="37" r="18" className="fill-marigold-soft" />
      <path d="M14 32c8 0 15-4 18-10 4 6 10 9 18 9-1-10-8-16-18-16s-18 6-18 17z" className="fill-cover-night" />
      <g className="stroke-ink" strokeWidth="2.2" fill="none" strokeLinecap="round">
        <circle cx="25" cy="38" r="5" />
        <circle cx="39" cy="38" r="5" />
        <path d="M30 38h4M27 48q5 4 10 0" />
      </g>
      <circle cx="25" cy="38" r="1.8" className="fill-ink" />
      <circle cx="39" cy="38" r="1.8" className="fill-ink" />
    </svg>
  );
}

/** A maker's face. Decoration: the name is always next to it. */
export function PersonAvatar({ maker, size = 48 }: { readonly maker: Pick<Maker, "kind" | "avatar">; readonly size?: number }) {
  return maker.kind === "child" ? <ChildAvatar avatar={maker.avatar ?? ""} size={size} /> : <GrownUpAvatar size={size} />;
}
