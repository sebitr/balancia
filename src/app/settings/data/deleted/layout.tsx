import type { ReactNode } from "react";
import { AreaMessages } from "@/i18n/area-messages";

/**
 * Hands the deleted groups' screens their words: step 3's list, day and copy
 * sheet, read here outside any group. See `client-messages.ts`.
 */
export default function DeletedGroupsLayout({
  children,
}: {
  children: ReactNode;
}) {
  return <AreaMessages area="deletedGroups">{children}</AreaMessages>;
}
