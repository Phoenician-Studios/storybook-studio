import type { StaffView } from "@storybook-studio/db/access";
import { endStaffViewAction } from "@/lib/staffView/actions";
import { StaffViewPageTrail } from "./StaffViewPageTrail";

// The god view's banner (SS-190): fixed at the top of every parent, editor
// and kid page while a staff member views the app as someone, with no way to
// close it but Exit, which ends the view. Staff-facing words, not a child's.
// It looks the same in every route group (docs/skins.md), so it keeps its own
// fixed sizes instead of the skin utilities: the family's screens under it
// wear their own skin, and the banner must not change with them.
export function StaffViewBanner({ view }: { view: StaffView }) {
  const whom = view.viewing === "parent" ? "this family's parent" : `${view.childNickname ?? "a child"}'s kid screens`;
  return (
    <>
      <div
        role="region"
        aria-label="Staff view"
        data-staff-view-banner=""
        className="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 border-b-4 border-ink bg-staff-view px-4 py-2 text-ink"
      >
        <p className="font-bold">
          Staff view ({view.staffHandle}): you are seeing the app as {whom}. View only: nothing here is saved, sent or bought.
        </p>
        <form action={endStaffViewAction}>
          <button type="submit" className="min-h-[48px] min-w-[48px] rounded-[14px] border-2 border-ink bg-white px-4 font-bold">
            Exit staff view
          </button>
        </form>
      </div>
      <StaffViewPageTrail />
    </>
  );
}

/** The same banner where a server component already has the view, or nothing. */
export function MaybeStaffViewBanner({ view }: { view: StaffView | null }) {
  return view === null ? null : <StaffViewBanner view={view} />;
}
