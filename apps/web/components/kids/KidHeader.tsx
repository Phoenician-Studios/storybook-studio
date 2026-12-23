import { BrandLogo } from "@/components/brand/BrandLogo";

// The header of the kid screens (SS-64): the logo and name only, no links
// out of kid mode.

export const lockIcon = (
  <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
    <rect x="5" y="10" width="14" height="10" rx="2" />
    <path d="M8 10V7a4 4 0 018 0v3" />
  </svg>
);

export function KidHeader() {
  return (
    <header className="flex items-center px-4 py-5 sm:px-8">
      <BrandLogo />
    </header>
  );
}
