import { ScreenSkeleton } from "@/components/layout/screen-skeleton";

/** Home takes the width the other screens beside it do not. */
export default function DashboardLoading() {
  return <ScreenSkeleton rows={3} wide />;
}
