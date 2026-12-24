import type { ContributorRole } from "@storybook-studio/db/access";

/** What each role is called and drawn as, on the role tiles and the page credits (SS-87, SS-231). */
export const roleInfo: Readonly<Record<ContributorRole, { readonly name: string; readonly mark: React.ReactNode }>> = {
  writer: { name: "Writes the words", mark: <path d="M4 20l1-4.5L16 4.5l3.5 3.5L8.5 19zM14 6.5l3.5 3.5" /> },
  illustrator: {
    name: "Draws the pictures",
    mark: <path d="M12 3.5a8.5 8.5 0 100 17c1.6 0 2-1 1.6-2.2-.5-1.5.3-2.8 1.9-2.8H18c1.8 0 2.5-1.5 2.5-3.5 0-4.7-3.8-8.5-8.5-8.5zM7.5 12v.1M9.5 8v.1M14.5 7.5v.1" />,
  },
  editor: { name: "Edits words and pictures", mark: <path d="M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.3 15.3L20.5 20.5M7.8 10.6l2 2 3.5-3.8" /> },
};

export function RoleMark({ role, size = 26 }: { readonly role: ContributorRole; readonly size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {roleInfo[role].mark}
    </svg>
  );
}
