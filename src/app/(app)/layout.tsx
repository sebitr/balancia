import { redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { KnownGroupsOwner } from "@/components/layout/known-groups";
import { readNarrowWindow } from "@/components/layout/narrow-window-cookie";
import { userShellActor } from "@/components/layout/shell-actor";
import { readSidebarCollapsed } from "@/components/layout/sidebar-cookie";
import { DeviceHandover } from "@/components/offline/device-handover";
import { getCurrentUser } from "@/lib/security/actor";

/**
 * Layout for pages that require a signed-in *user* (not a guest). Guests live
 * under /groups/[groupId], which authorizes them separately.
 *
 * Home, Notifications and the rest get the desktop sidebar like a group does,
 * with no group lit and Add asking which group first; see `AppShell`.
 */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const user = await getCurrentUser();
  if (!user) {
    redirect("/sign-in");
  }

  // Whose groups the sidebar may keep and draw again; see `known-groups.tsx`.
  return (
    <KnownGroupsOwner userId={user.userId}>
      <DeviceHandover userId={user.userId} />
      <AppShell
        actor={await userShellActor(user)}
        sidebarCollapsed={await readSidebarCollapsed()}
        narrow={await readNarrowWindow()}
      >
        {children}
      </AppShell>
    </KnownGroupsOwner>
  );
}
