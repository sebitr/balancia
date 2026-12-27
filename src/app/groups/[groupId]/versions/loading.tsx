import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** Wide like the page it stands for, under the group's header. */
export default function VersionsLoading() {
  return <ScreenSkeleton rows={4} wide />;
}
