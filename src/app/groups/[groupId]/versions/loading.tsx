import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** A single column, unlike the group's other screens; see `../loading.tsx`. */
export default function VersionsLoading() {
  return <ScreenSkeleton rows={4} />;
}
