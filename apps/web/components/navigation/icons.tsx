import type { ReactNode } from "react";

// The menus' icons (SS-243): our own line drawings, always beside a word and
// hidden from assistive technology.

const paths = {
  home: <path d="M4 11l8-7 8 7M6 9.5V20h12V9.5M10 20v-6h4v6" />,
  bookshelf: <path d="M4 4h4v16H4zM10 4h4v16h-4zM16.2 5.4l3.4-.9 3 14.6-3.4.9zM2 20h20" />,
  children: <path d="M9 11a3.5 3.5 0 100-7 3.5 3.5 0 000 7zM2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 5a3 3 0 010 6M18 14.5c2.2.9 3.5 2.9 3.5 5.5" />,
  settings: <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />,
  kidMode: <path d="M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2zM11 18h2" />,
  plan: <path d="M9 18h6M10 21h4M8.5 15c-1.7-1.2-2.7-3-2.7-5a6.2 6.2 0 0112.4 0c0 2-1 3.8-2.7 5z" />,
  pages: <path d="M4 20l1-5L16 4l4 4L9 19zM13.5 6.5l4 4" />,
  cover: <path d="M7 3h11a1 1 0 011 1v16a1 1 0 01-1 1H7a2 2 0 01-2-2V5a2 2 0 012-2zM9 3v18M12.5 8h3.5" />,
  preview: <path d="M12 6c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-13c-3-.5-6 0-8 1.5zM12 6v13" />,
  checks: <path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6zM9 12l2 2 4-4" />,
} as const satisfies Record<string, ReactNode>;

export type NavIconName = keyof typeof paths;

export function NavIcon({ name, size = 20 }: { readonly name: NavIconName; readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none">
      {paths[name]}
    </svg>
  );
}
