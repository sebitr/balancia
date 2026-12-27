import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/**
 * Keeps its title bar at every width, unlike the group's other screens: the
 * tab lit over this one says Transactions, so the page draws its own name.
 */
export default function RecurringLoading() {
  return <ScreenSkeleton rows={4} wide />;
}
