import { Suspense } from "react";
import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/layout/app-shell";
import { GroupHeader } from "@/components/layout/group-header";
import {
  GroupHeaderFacts,
  GroupHeaderFactsFallback,
} from "@/components/layout/group-header-facts";
import { GroupNav } from "@/components/layout/group-nav";
import { GroupSwitcher } from "@/components/layout/group-switcher";
import { KnownGroupsOwner } from "@/components/layout/known-groups";
import { readNarrowWindow } from "@/components/layout/narrow-window-cookie";
import { userShellActor } from "@/components/layout/shell-actor";
import { readSidebarCollapsed } from "@/components/layout/sidebar-cookie";
import { SidebarGroupAdd } from "@/components/layout/sidebar-group-add";
import { LiveGroupProvider } from "@/components/live/live-group";
import { OfflineEntryProvider } from "@/components/offline/offline-entry";
import { OutboxFlusher } from "@/components/offline/outbox-flusher";
import { PendingStrip } from "@/components/offline/pending-strip";
import { AreaMessages } from "@/i18n/area-messages";
import { FaceHuesProvider } from "@/components/ui/face-hues";
import { getEnv } from "@/lib/env";
import { listFaceHues } from "@/modules/groups/face-hues";
import { sharesLiveEntries } from "@/modules/live/entries";
import { getDeviceGuestSessions } from "@/lib/security/actor";
import {
  loadDeviceGroupLinks,
  type DeviceGroupLink,
} from "@/modules/guests/device";
import { requireGroupAccess } from "@/lib/actions";
import {
  AuthenticationRequiredError,
  AuthorizationError,
  type GroupAccess,
} from "@/lib/security/authorization";

/**
 * Group shell.
 *
 * Authorization happens here, once, before any child page loads data. Members
 * and guests both land here; the difference is what `authorizeGroup` grants
 * them, not which layout they get. The pages under it ask again, through the
 * same `requireGroupAccess`, and are answered from what this render already
 * read rather than with a second query.
 *
 * The authorization call is isolated in its own function so the try/catch does
 * not wrap any JSX — a rejected render inside a catch would swallow errors
 * from the children too.
 */
async function resolveAccess(groupId: string): Promise<GroupAccess> {
  try {
    return await requireGroupAccess(groupId);
  } catch (error) {
    if (error instanceof AuthenticationRequiredError) {
      redirect(`/sign-in?next=/groups/${groupId}`);
    }
    if (error instanceof AuthorizationError) {
      // Deliberately indistinguishable from "no such group": whether a group
      // exists is not something an outsider should be able to probe.
      notFound();
    }
    throw error;
  }
}

/**
 * The groups this browser holds a guest seat in, when there are two or more.
 *
 * Null for one: a guest with only this group has nowhere else to go, and
 * gets neither the phone's back chevron nor the desktop's rail of groups.
 */
async function guestDeviceGroups(): Promise<DeviceGroupLink[] | null> {
  const held = await getDeviceGuestSessions();
  return held.length > 1 ? loadDeviceGroupLinks(held) : null;
}

export default async function GroupLayout({
  children,
  entry,
  params,
}: LayoutProps<"/groups/[groupId]">) {
  const { groupId } = await params;
  const access = await resolveAccess(groupId);
  const live = !getEnv().DEMO_MODE;
  const [actor, sidebarCollapsed, narrow, faceHues, deviceGroups, sharing] =
    await Promise.all([
      access.actor.kind === "guest"
        ? { label: access.actor.displayName, isGuest: true as const }
        : userShellActor(access.actor),
      readSidebarCollapsed(),
      readNarrowWindow(),
      // Read once for the whole group, after the authorization above: which
      // hue each participant's face wears, by account where they have one.
      listFaceHues(access.groupId),
      access.actor.kind === "guest" ? guestDeviceGroups() : null,
      // Whether what this reader writes may be seen while they write it. The
      // server holds them to it as well; this spares the asking. A guest has no
      // account to keep the choice in, and shares like everybody else.
      live && access.actor.kind === "user"
        ? sharesLiveEntries(access.actor.userId)
        : true,
    ]);

  /*
   * Wrapping the shell rather than sitting inside it, so that the bottom
   * bar is under the provider too. `bottomNav` is an element created here
   * and rendered by `AppShell`, and context follows where a thing is
   * rendered — which is what lets the bar's "Add" open the local drawer
   * when a routed one could not load.
   *
   * It also says who is here, to everything below that reads or writes the
   * device's own store — so the queue sends only this person's entries and
   * the drawer offers back only their draft. Resolved above already, so it
   * costs nothing. See `DeviceActorProvider`.
   */
  const shell = (
    <FaceHuesProvider hues={faceHues}>
      <OfflineEntryProvider
        groupId={access.groupId}
        userId={access.actor.kind === "user" ? access.actor.userId : null}
        participantId={access.participantId}
      >
        {/* Who else in the group is adding or editing something, for the
            page, the drawer over it and the form in either. */}
        <LiveGroupProvider
          groupId={access.groupId}
          enabled={live}
          sharing={sharing}
        >
          <AppShell
            actor={actor}
            bottomNav={<GroupNav groupId={access.groupId} />}
            // From `lg` up the sidebar lights this group and its Add adds to it —
            // inside the offline provider for the same reason as the bar: Add
            // opens the local drawer when the routed one cannot load.
            group={{ id: access.groupId, name: access.group.name }}
            sidebarAdd={<SidebarGroupAdd groupId={access.groupId} />}
            sidebarCollapsed={sidebarCollapsed}
            narrow={narrow}
            guestDeviceGroups={deviceGroups ?? undefined}
            // The same navigation as the bar, as tabs under the group's name,
            // from `lg` up. The name is drawn at once from the authorization
            // above; the tile and the counts stream in behind it — unless this
            // device's window was last a phone's, where the header is not drawn
            // and its counts are not read (see `narrow-window.ts`).
            groupHeader={
              <GroupHeader groupId={access.groupId}>
                {narrow ? (
                  <GroupHeaderFactsFallback name={access.group.name} />
                ) : (
                  <Suspense
                    fallback={
                      <GroupHeaderFactsFallback name={access.group.name} />
                    }
                  >
                    <GroupHeaderFacts
                      groupId={access.groupId}
                      name={access.group.name}
                    />
                  </Suspense>
                )}
              </GroupHeader>
            }
            // The name is already resolved by the authorization above, so the header
            // costs no query of its own; the switcher asks for the rest on opening.
            leading={
              <GroupSwitcher
                groupId={access.groupId}
                groupName={access.group.name}
                isGuest={access.actor.kind === "guest"}
                otherGuestGroups={deviceGroups !== null}
              />
            }
          >
            {/* What has not reached the server yet, above whatever screen of the
          group is showing — including the balances it is not in. It renders
          nothing at all with an empty queue and a network. */}
            <div className="mb-4 empty:mb-0">
              <PendingStrip />
            </div>
            {children}
            {/* The add-entry drawer, when a navigation into it was intercepted. It
          lives beside the group rather than inside it so that opening it
          leaves the screen underneath mounted, scrolled where it was. */}
            {entry}
            {/* Drains the offline queue whenever there is reason to think it can
          be drained. Mounted in the group shell rather than the root layout
          because a group is the only place entries are queued from, and the
          only place the refresh it triggers has anything to refresh. */}
            <OutboxFlusher />
          </AppShell>
        </LiveGroupProvider>
      </OfflineEntryProvider>
    </FaceHuesProvider>
  );

  /*
   * The strings only a group's screens ask for — the entry form, the receipt
   * scanner, the statistics, the reminders — arrive with the group rather
   * than with every page. Around the whole shell, the drawer slot included:
   * all of it is the group's.
   *
   * And whose groups the sidebar, the switcher and the palette may keep and
   * draw again — nobody's, for a guest. See `known-groups.tsx`.
   */
  return (
    <AreaMessages area="group">
      <KnownGroupsOwner
        userId={access.actor.kind === "user" ? access.actor.userId : null}
      >
        {shell}
      </KnownGroupsOwner>
    </AreaMessages>
  );
}
