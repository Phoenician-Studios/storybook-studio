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
    <header className="flex items-center gap-4 px-4 py-5 sm:px-8">
      <svg width="44" height="44" viewBox="0 0 36 36" aria-hidden="true">
        <rect x="3" y="6" width="30" height="24" rx="5" fill="#0B6E6A" />
        <path d="M18 9v19M7 11c4-1 8 0 11 2 3-2 7-3 11-2" stroke="#FFF9F0" strokeWidth="2.2" fill="none" strokeLinecap="round" />
        <circle cx="27" cy="7" r="4" fill="#F4B23E" />
      </svg>
      <span className="font-story text-2xl font-semibold">Storybook Studio</span>
    </header>
  );
}
