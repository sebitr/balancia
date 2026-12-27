import type { ReactNode } from "react";
import { AreaMessages } from "@/i18n/area-messages";

/**
 * The strings a group's screens ask for: the entry form, the receipt scanner,
 * the statistics, the reminders. They arrive with the first group rather than
 * with every page.
 *
 * Above `[groupId]`, and that is the point of the file. The strings are the
 * same whichever group is open, and they are most of what a group's shell
 * weighs. In the group's own layout every group carried its own copy, so a
 * phone preloading the groups on Home downloaded them once for each. The
 * router fetches a layout that several addresses share once, and keeps it.
 *
 * So nothing here may depend on which group it is, and nothing may be read:
 * authorization is `[groupId]/layout.tsx`'s, below.
 */
export default function GroupsLayout({ children }: { children: ReactNode }) {
  return <AreaMessages area="group">{children}</AreaMessages>;
}
