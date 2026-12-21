import "server-only";
import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { getDb } from "@/lib/db/client";
import {
  activityEvents,
  groupMembers,
  guestInvitations,
  participants,
} from "@/lib/db/schema";
import {
  AuthorizationError,
  requirePermission,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import { generateToken } from "@/lib/security/tokens";
import { recordActivity } from "@/modules/activity/service";
import { recordSeatRequestNotification } from "@/modules/notifications/events";
import { dispatchNotifications } from "@/modules/notifications/service";
import {
  previewGroupCopy,
  restoreGroupAsCopy,
  type RestorePreview,
  type RestoreRefusal,
} from "./restore";
import { readEarlierVersion } from "./service";

/**
 * Making a new group from an earlier version this server kept (frames S3–S6).
 *
 * The copy is made by the one restorer (`restoreGroupAsCopy`), exactly as a
 * group taken out of a cloud backup is; this file adds the three things only
 * a version kept here can do, because only here is the original still beside
 * it:
 *
 *  - **The restorer's place is found, not asked.** Their place in the group
 *    today, when the version has it and it had not left. Otherwise they are
 *    asked "Which one is you?", as from a backup.
 *  - **The members still in the group are asked into the copy.** Every other
 *    place in the version whose place in the group belongs *today* to an
 *    account that is still a member gets the request people already know
 *    (people-across-groups.md, C3 and D3): "Ada made a copy of Ski trip as on
 *    3 March. Take your place as Ben?", with Accept and Not me. Nobody is put
 *    into the copy without pressing a button (§3, rule 5), and the account is
 *    read from the live group, never from the version, which holds no account
 *    ids. A guest, an account that has left, a place that had left by that
 *    day: names, until the owner invites them.
 *  - **The original says so.** One line in its activity, "Ada made a copy of
 *    this group as it was on 3 March", and nothing else in it changes
 *    (question 6). The copy has its own first line from the restorer.
 *
 * All of it is written in the restorer's one transaction, through its
 * `alsoWrite`: there is never a copy whose requests went missing, or an
 * activity line about a copy that was not made.
 *
 * ## In the request, not a job
 *
 * The brief drew a `snapshot.restore` queue, with the screen showing it run.
 * This runs in the Server Action instead, as the cloud restore runs in its
 * route: the person is on the sheet waiting for the group, the restorer's own
 * limits bound the work to seconds for the largest group a version may hold,
 * and a job would add a record of its own to poll for no gain in what can go
 * wrong. Unlike the cloud case there is nothing to hold between request and
 * job — the version is already here — so the day a group outgrows a request,
 * moving this behind a queue is a change of caller, not of restorer.
 */

/** A place in the version, as the sheet offers it. */
export interface VersionPlace {
  /** Its id in the version, which the restorer is answered with. */
  readonly id: string;
  readonly displayName: string;
}

export interface VersionCopyPreview extends RestorePreview {
  readonly groupName: string;
  readonly coversDay: string;
  readonly entryCount: number;
  readonly peopleCount: number;
  /**
   * The reader's own place in the version, when it is found there; null when
   * the sheet has to ask.
   */
  readonly you: VersionPlace | null;
  /** The places the reader may pick from, when it asks. */
  readonly places: readonly VersionPlace[];
  /**
   * Who would be asked to join the copy, by their place in the version: the
   * sheet leaves out whichever one the reader picks as theirs.
   */
  readonly asked: readonly VersionPlace[];
}

export type VersionCopyRefusal =
  | RestoreRefusal
  /** No such version of this group, or none the reader may see. */
  | { readonly code: "gone" };

function userActorOf(access: GroupAccess): UserActor {
  requirePermission(access, "copyEarlierVersion");
  if (access.actor.kind !== "user") throw new AuthorizationError();
  return access.actor;
}

export interface VersionPeople {
  readonly name: string;
  readonly places: readonly (VersionPlace & { readonly removed: boolean })[];
}

/** The parts of a kept export this file reads, checked loosely. */
export function peopleOf(content: unknown): VersionPeople | null {
  if (typeof content !== "object" || content === null) return null;
  const record = content as {
    group?: { name?: unknown };
    participants?: unknown;
  };
  if (typeof record.group?.name !== "string") return null;
  if (!Array.isArray(record.participants)) return null;
  const places: (VersionPlace & { removed: boolean })[] = [];
  for (const entry of record.participants as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const person = entry as {
      id?: unknown;
      displayName?: unknown;
      removedAt?: unknown;
    };
    if (typeof person.id !== "string") continue;
    if (typeof person.displayName !== "string") continue;
    places.push({
      id: person.id.toLowerCase(),
      displayName: person.displayName,
      removed: typeof person.removedAt === "string",
    });
  }
  return { name: record.group.name, places };
}

/**
 * The accounts that hold, today, the places of the group the version names,
 * and are still members of it — keyed by the place's id. One account per
 * place, and one place per account.
 */
async function accountsStillInGroup(
  db: Database,
  groupId: string,
  placeIds: readonly string[],
): Promise<Map<string, string>> {
  if (placeIds.length === 0) return new Map();
  const rows = await db
    .select({ placeId: participants.id, userId: participants.userId })
    .from(participants)
    .innerJoin(
      groupMembers,
      and(
        eq(groupMembers.groupId, participants.groupId),
        eq(groupMembers.userId, participants.userId),
      ),
    )
    .where(
      and(
        eq(participants.groupId, groupId),
        inArray(participants.id, [...placeIds]),
        isNotNull(participants.userId),
        isNull(participants.removedAt),
      ),
    );
  const byPlace = new Map<string, string>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row.userId || seen.has(row.userId)) continue;
    seen.add(row.userId);
    byPlace.set(row.placeId, row.userId);
  }
  return byPlace;
}

/**
 * The reader's place in the version: their place in the group today, if the
 * version has it and it had not left by then.
 */
function readerPlace(
  access: GroupAccess,
  people: VersionPeople,
): VersionPlace | null {
  if (!access.participantId) return null;
  const mine = people.places.find(
    (place) => place.id === access.participantId && !place.removed,
  );
  return mine ? { id: mine.id, displayName: mine.displayName } : null;
}

/** Frame S3's numbers: what a copy of this version would bring back, and who would be asked. */
export async function previewCopyFromVersion(
  access: GroupAccess,
  versionId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<VersionCopyPreview | ({ readonly ok: false } & VersionCopyRefusal)> {
  const actor = userActorOf(access);
  const db = options.db ?? getDb();
  const version = await readEarlierVersion(access, versionId, { db });
  const people = version ? peopleOf(version.content) : null;
  if (!version || !people) return { ok: false, code: "gone" };

  const open = people.places.filter((place) => !place.removed);
  const you = readerPlace(access, people);
  const preview = await previewGroupCopy(actor, version.content, {
    restorerParticipantId: you?.id ?? open[0]?.id ?? "",
    db,
    now: options.now,
  });
  if (!preview.ok) return preview;

  const accounts = await accountsStillInGroup(
    db,
    access.groupId,
    open.map((place) => place.id),
  );
  const asked = open
    .filter((place) => {
      const account = accounts.get(place.id);
      return account !== undefined && account !== actor.userId;
    })
    .map((place) => ({ id: place.id, displayName: place.displayName }));

  return {
    ...preview,
    groupName: people.name,
    coversDay: version.coversDay,
    entryCount: version.entryCount,
    peopleCount: people.places.length,
    you,
    places: open.map((place) => ({
      id: place.id,
      displayName: place.displayName,
    })),
    asked,
  };
}

export interface VersionCopy {
  readonly ok: true;
  readonly groupId: string;
  /** Members of the original asked to take their place in the copy. */
  readonly asked: number;
}

/**
 * Makes the copy (frame S3's confirm), asks the members still in the group
 * into it (S5), and writes the original's line (S6).
 *
 * `you` is used only when the reader's own place is not in the version: where
 * it is, it is theirs, whatever the browser says.
 */
export async function copyFromVersion(
  access: GroupAccess,
  versionId: string,
  answers: { readonly you: string; readonly name: string },
  options: { db?: Database; now?: Date } = {},
): Promise<VersionCopy | ({ readonly ok: false } & VersionCopyRefusal)> {
  const actor = userActorOf(access);
  const db = options.db ?? getDb();
  const version = await readEarlierVersion(access, versionId, { db });
  const people = version ? peopleOf(version.content) : null;
  if (!version || !people) return { ok: false, code: "gone" };

  const you = readerPlace(access, people)?.id ?? answers.you;
  const notificationIds: string[] = [];
  let asked = 0;

  const result = await restoreGroupAsCopy(actor, version.content, {
    restorerParticipantId: you,
    name: answers.name,
    asOf: version.coversDay,
    db,
    now: options.now,
    alsoWrite: async (tx, copy) => {
      const accounts = await accountsStillInGroup(tx, access.groupId, [
        ...copy.places.keys(),
      ]);
      for (const [sourceId, userId] of accounts) {
        if (userId === actor.userId) continue;
        const place = copy.places.get(sourceId);
        if (!place || place.removed || place.id === copy.restorerId) continue;

        // As in `requestLinkForSeat`: the column wants a token, and nobody is
        // ever given this one. The request is answered by its account, by id.
        const token = generateToken();
        const [invitation] = await tx
          .insert(guestInvitations)
          .values({
            groupId: copy.groupId,
            participantId: place.id,
            tokenHash: token.hash,
            tokenPrefix: token.prefix,
            createdByUserId: actor.userId,
            invitedUserId: userId,
            existingSeat: true,
            copyOf: { name: people.name, asOf: copy.asOf },
          })
          .returning({ id: guestInvitations.id });
        notificationIds.push(
          ...(await recordSeatRequestNotification(tx, {
            groupId: copy.groupId,
            groupName: copy.name,
            invitationId: invitation.id,
            invitedUserId: userId,
            inviterLabel: actor.name,
            seatName: place.displayName,
            existingSeat: true,
            copyOf: { name: people.name, asOf: copy.asOf },
          })),
        );
        asked += 1;
      }

      await recordActivity(tx, {
        groupId: access.groupId,
        action: "group.copied",
        entityType: "group",
        entityId: copy.groupId,
        actorType: "user",
        actorUserId: actor.userId,
        actorParticipantId: access.participantId,
        actorLabel: actor.name,
        metadata: { asOf: copy.asOf },
      });
    },
  });
  if (!result.ok) return result;

  // Pushed now rather than by the sweep a few minutes on: unlike a request
  // made from People, there is no Undo on the restorer's screen to wait for.
  await dispatchNotifications(notificationIds);
  return { ok: true, groupId: result.groupId, asked };
}

/** How long a copy says what it is a copy of, once nobody is left to answer. */
const BANNER_DAYS = 14;

export interface CopyOrigin {
  readonly name: string;
  /** `YYYY-MM-DD`. */
  readonly asOf: string;
  /** People asked to take their place who have not answered yet. */
  readonly asked: number;
}

/**
 * Frame S4: what a copy was made from, for the banner over it, or null for a
 * group that is not a copy or has stopped needing to say so.
 *
 * Read from the copy's own first activity line, which the restorer writes
 * with the name and the day (`restoredFrom`), so a copy out of a cloud backup
 * says it too. The banner stays while anybody asked has still to answer, and
 * for two weeks in any case: after that it is simply the group.
 */
export async function describeCopyOrigin(
  groupId: string,
  options: { db?: Database; now?: Date } = {},
): Promise<CopyOrigin | null> {
  const db = options.db ?? getDb();
  const now = options.now ?? new Date();
  const [[created], [pending]] = await Promise.all([
    db
      .select({
        metadata: activityEvents.metadata,
        createdAt: activityEvents.createdAt,
      })
      .from(activityEvents)
      .where(
        and(
          eq(activityEvents.groupId, groupId),
          eq(activityEvents.action, "group.created"),
        ),
      )
      .orderBy(asc(activityEvents.createdAt))
      .limit(1),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(guestInvitations)
      .innerJoin(
        participants,
        eq(participants.id, guestInvitations.participantId),
      )
      .where(
        and(
          eq(guestInvitations.groupId, groupId),
          isNotNull(guestInvitations.copyOf),
          isNull(guestInvitations.revokedAt),
          isNull(participants.userId),
        ),
      ),
  ]);
  const from = (created?.metadata as { restoredFrom?: unknown } | null)
    ?.restoredFrom as { name?: unknown; asOf?: unknown } | undefined;
  if (
    !created ||
    typeof from?.name !== "string" ||
    typeof from.asOf !== "string"
  ) {
    return null;
  }
  const asked = pending?.count ?? 0;
  const fresh =
    now.getTime() - created.createdAt.getTime() <
    BANNER_DAYS * 24 * 60 * 60 * 1000;
  if (asked === 0 && !fresh) return null;
  return { name: from.name, asOf: from.asOf, asked };
}
