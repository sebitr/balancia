import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** A single column, unlike the group's other screens; see `../loading.tsx`. */
export default function PayoutsLoading() {
  return <ScreenSkeleton rows={4} />;
}
