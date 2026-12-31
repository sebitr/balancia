import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** As wide as the page it stands in for. */
export default function PersonLoading() {
  return <ScreenSkeleton rows={3} wide />;
}
