/* eslint-disable @next/next/no-img-element -- a static SVG from public/: next/image optimisation isn't used on Workers */

// The logo (SS-222, docs/skins.md): the open-book house with a sun in its
// doorway, and the name, on a white or cream ground. One file with outlined
// lettering, so it looks the same in both skins and needs no font. The name
// is a working name (SS-47).

const sizeClass = {
  /** Page headers. */
  md: "h-10",
  /** The marketing footer. */
  sm: "h-8",
} as const;

export function BrandLogo({ size = "md" }: { readonly size?: keyof typeof sizeClass }) {
  return <img src="/brand/logo.svg" alt="Storybook Studio" width={176} height={40} className={`${sizeClass[size]} w-auto max-w-none flex-none`} />;
}
