import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** A single list, unlike the group's other screens; see `../loading.tsx`. */
export default function ActivityLoading() {
  return <ScreenSkeleton rows={4} titleUntil="lg" wide />;
}
