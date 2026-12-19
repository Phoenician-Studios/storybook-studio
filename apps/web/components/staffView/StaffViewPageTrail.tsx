"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { recordStaffViewPageAction } from "@/lib/staffView/actions";

// The god view's page trail (SS-190): reports each page a staff view opens,
// by path only, to the staff view trail. Rendered only inside the banner, so
// only during a view.
export function StaffViewPageTrail() {
  const pathname = usePathname();
  useEffect(() => {
    void recordStaffViewPageAction(pathname).catch(() => undefined);
  }, [pathname]);
  return null;
}
