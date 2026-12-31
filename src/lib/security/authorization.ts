import "server-only";
import { and, eq } from "drizzle-orm";
import type { Messages } from "next-intl";
import { z } from "zod";
import { getDb, type Database } from "@/lib/db/client";
import { groupMembers, groups, participants } from "@/lib/db/schema";

/**
 * Central authorization.
 *
 * Every group-scoped read and mutation passes through `authorizeGroup`. The
 * function takes the *claimed* group ID and the actor, and answers with an
 * `GroupAccess` that carries the group ID it actually verified. Callers then
 * scope their queries with that verified ID.
 *
 * Two rules make insecure direct object references hard to write here:
 *
 *  1. Authorization runs before the record is fetched, never after. There is no
 *     "load the expense, then check its group" path — repository helpers take a
 *     group ID and filter on it.
 *  2. A guest's access is pinned to the group in their session. Passing a
 *     different group ID cannot widen it; it can only fail. A user acting
 *     through a group-pinned API token is pinned by the same rule and in the
 *     same place — see `tokenGroupId` below.
 */

export type ActorKind = "user" | "guest";

export interface UserActor {
  readonly kind: "user";
  readonly userId: string;
  readonly email: string;
  readonly name: string;
  /**
   * The one group this actor may touch, when they arrived on an API token
   * pinned to a group. Absent for every other way in — a cookie, a native
   * client, an unpinned key — which is the ordinary case.
   *
   * It lives on the actor rather than being checked by each route because a
   * pin is a fact about *who is asking*, exactly like a guest's `groupId` two
   * interfaces down, and `authorizeGroup` is the one place that already reads
   * such a fact before it fetches anything. A route cannot forget it, and a
   * route added next year inherits it without knowing tokens exist.
   *
   * Set only by `apiActor` in `app/api/mobile.ts`. `getCurrentActor()` never
   * produces one, so no Server Component and no Server Action can see it.
   */
  readonly tokenGroupId?: string;
  /**
   * True when this actor arrived on an API key rather than on a session.
   *
   * A key authenticates as its owner, and nearly every route answers it
   * exactly as it would answer them. This is for the few that answer it with
   * less: the settle-up route leaves out the payout details of the people its
   * owner owes, because a key is a credential that gets pasted into other
   * people's software and nothing a script does needs somebody's IBAN.
   *
   * Set only by `apiActor`, beside `tokenGroupId` and for the same reason: it
   * is a fact about who is asking, and the actor is where such facts travel.
   */
  readonly viaApiToken?: true;
  /**
   * True when this actor is an AI assistant acting for the account through
   * `/mcp`, with an OAuth grant or an API key used there.
   *
   * Set only by `actorOf` in `modules/agent-access/principal.ts`: the REST API
   * (`apiActor`) is a different road, a script the owner wrote, and does not
   * set it. It rides the actor so that every write that already derives its
   * activity event and its notification from the access context says it
   * without each call site having to remember.
   */
  readonly viaAssistant?: true;
}

export interface GuestActor {
  readonly kind: "guest";
  readonly groupId: string;
  readonly participantId: string;
  readonly displayName: string;
  readonly sessionId: string;
}

export type Actor = UserActor | GuestActor;

/** What an actor is allowed to do inside one group. */
export interface GroupPermissions {
  readonly viewGroup: boolean;
  readonly addExpense: boolean;
  readonly editAnyExpense: boolean;
  readonly addSettlement: boolean;
  readonly uploadReceipt: boolean;
  readonly manageRecurring: boolean;
  readonly manageParticipants: boolean;
  /**
   * Taking someone out of the group, and putting them back. Separate from
   * `manageParticipants` because adding a name is housekeeping while removing
   * one reaches into everyone's balances — the owner keeps that one.
   */
  readonly removeParticipants: boolean;
  /**
   * Taking yourself out of the group. Not a lesser `removeParticipants`: it
   * names nobody but the one asking, so it reaches into no one else's
   * balances, and the way out of a group should not depend on asking somebody
   * for it.
   *
   * A member's alone. The owner cannot leave a group they own: nothing passes
   * it on while they are still here, so it would be left with nobody to hold
   * the door, restore anyone or delete it. Nor can a guest. Their seat may be
   * the one a group started without an account keeps for its future owner
   * (`claimGuestSession`), and in a group nobody owns yet, nobody could put
   * them back or invite them again. See `removeParticipant`.
   */
  readonly leaveGroup: boolean;
  readonly manageInvitations: boolean;
  /**
   * Reading the group's own link, and making a new one. Apart from
   * `manageInvitations`, which also covers the personal links and the requests
   * to an account, because one guest holds this and not those: see
   * `CREATOR_GUEST_PERMISSIONS`.
   */
  readonly manageGroupLink: boolean;
  readonly manageGroupSettings: boolean;
  readonly importData: boolean;
  readonly exportData: boolean;
  readonly deleteGroup: boolean;
  readonly transferOwnership: boolean;
  /**
   * Looking at the group as it was on an earlier day, read-only, from the
   * versions this server keeps (`modules/snapshots/`). A member's as well as
   * the owner's (`docs/design/group-snapshots.md`, question 13): they could
   * already read every entry and every line of the activity. Not a guest's,
   * for the reason the export is not: a guest link is a bearer token that may
   * be forwarded, and the group's past laid out day by day — entries deleted
   * since included — is a sharper tool than the same data read a page at a
   * time.
   */
  readonly viewEarlierVersions: boolean;
  /**
   * Making a new group from one of those versions. The owner's alone (§4.4):
   * it makes a group and asks people into it, and who is asked in is the
   * owner's decision, as letting anybody in is.
   */
  readonly copyEarlierVersion: boolean;
}

export interface GroupAccess {
  /** The group the actor is verified against. Use this, not the request's value. */
  readonly groupId: string;
  readonly actor: Actor;
  /** The actor's participant row in this group, if they have one. */
  readonly participantId: string | null;
  /**
   * What this group calls the actor: the name on their own row in it.
   *
   * Not `actor.name`, which is the account's and may be one nobody here has
   * ever seen. Read it through `nameInGroup`. Absent from an access built by
   * hand, like `defaultSplit` below.
   */
  readonly displayName?: string;
  readonly role: "owner" | "member" | "guest";
  readonly permissions: GroupPermissions;
  readonly group: {
    readonly id: string;
    readonly name: string;
    readonly currencyMode: "separate" | "converted";
    readonly baseCurrency: string | null;
    readonly timezone: string;
    readonly archivedAt: Date | null;
    /**
     * The group's saved split, straight from the column.
     *
     * Unnarrowed on purpose: it crossed a JSON boundary and names people who
     * may since have left, so it is `groupSplitDefault` that turns it into
     * something usable — never a cast here.
     *
     * Optional because the several places that build an access synthetically —
     * a join preview, the recurring worker — have no group row in front of
     * them and no split to seed. Absent reads the same as none.
     */
    readonly defaultSplit?: unknown;
  };
}

/**
 * The reason a refusal gives: a key under `serverErrors` in the catalogue, so
 * a code with no sentence behind it fails `pnpm typecheck` rather than quietly
 * reaching the reader in English.
 */
export type AuthorizationCode = keyof Messages["serverErrors"];

export class AuthorizationError extends Error {
  /** Translated by the Server Action funnel; see `lib/actions.ts`. */
  readonly code: AuthorizationCode;

  /**
   * Built bare, it is the refusal an outsider gets, worded the same whether the
   * group exists or not. Built with a sentence, it must name its own reason too.
   *
   * The funnel translates a refusal by its code and never reads the sentence,
   * so a message passed alone used to reach the reader as the outsider's
   * refusal: the owner of a group was told they had no access to it, and so was
   * somebody who picked a person removed a minute before. The two overloads
   * make that a type error instead of a sentence nobody sees.
   */
  constructor();
  constructor(message: string, code: AuthorizationCode);
  constructor(
    message = "You do not have access to this group.",
    code: AuthorizationCode = "noGroupAccess",
  ) {
    super(message);
    this.name = "AuthorizationError";
    this.code = code;
  }
}

export class AuthenticationRequiredError extends Error {
  readonly code = "authRequired";

  constructor(message = "Sign in to continue.") {
    super(message);
    this.name = "AuthenticationRequiredError";
  }
}

/**
 * Guests are full financial participants: they can record and edit expenses,
 * settle up and upload receipts. What they cannot do is anything that would
 * let them escalate — managing people, links, group settings, ownership or
 * deletion.
 *
 * Bulk export is withheld for a different reason than the rest: a guest can
 * already read every expense on screen, so this is not about secrecy. It is
 * that an invitation link is a bearer token which may be forwarded, and a
 * one-request download of the group's entire financial history is a sharper
 * tool in the wrong hands than the same data read a page at a time.
 */
const GUEST_PERMISSIONS: GroupPermissions = {
  viewGroup: true,
  addExpense: true,
  editAnyExpense: true,
  addSettlement: true,
  uploadReceipt: true,
  manageRecurring: true,
  manageParticipants: false,
  removeParticipants: false,
  leaveGroup: false,
  manageInvitations: false,
  manageGroupLink: false,
  manageGroupSettings: false,
  importData: false,
  exportData: false,
  deleteGroup: false,
  transferOwnership: false,
  viewEarlierVersions: false,
  copyEarlierVersion: false,
};

/**
 * The guest who started the group, for as long as nobody owns it.
 *
 * A group started without an account has no owner until its creator makes one,
 * and so nobody could let anybody in: the link was shown once, on the screen
 * after "Create group", and "Add people" led to a page that offered nothing.
 * These are the two things such a group cannot begin without, on the one seat
 * that becomes the owner's when it is claimed (`claimGuestSession`). Personal
 * links, removing people and the settings still wait for the account.
 */
const CREATOR_GUEST_PERMISSIONS: GroupPermissions = {
  ...GUEST_PERMISSIONS,
  manageParticipants: true,
  manageGroupLink: true,
};

/**
 * A member is anyone who joined a group someone else owns. They run the money
 * side of it in full, and none of the door: who is let in, whose link is live
 * and who stops being in the group at all is the owner's alone. A member is
 * still someone the owner invited, not a co-owner.
 *
 * `manageParticipants` stays, because adding a name — the person who paid for
 * dinner and is not on the app — is part of recording expenses, not part of
 * administering the group. So does the one door that is theirs: leaving.
 */
const MEMBER_PERMISSIONS: GroupPermissions = {
  viewGroup: true,
  addExpense: true,
  editAnyExpense: true,
  addSettlement: true,
  uploadReceipt: true,
  manageRecurring: true,
  manageParticipants: true,
  removeParticipants: false,
  leaveGroup: true,
  manageInvitations: false,
  manageGroupLink: false,
  manageGroupSettings: false,
  importData: true,
  exportData: true,
  deleteGroup: false,
  transferOwnership: false,
  viewEarlierVersions: true,
  copyEarlierVersion: false,
};

const OWNER_PERMISSIONS: GroupPermissions = {
  viewGroup: true,
  addExpense: true,
  editAnyExpense: true,
  addSettlement: true,
  uploadReceipt: true,
  manageRecurring: true,
  manageParticipants: true,
  removeParticipants: true,
  leaveGroup: false,
  manageInvitations: true,
  manageGroupLink: true,
  manageGroupSettings: true,
  importData: true,
  exportData: true,
  deleteGroup: true,
  transferOwnership: true,
  viewEarlierVersions: true,
  copyEarlierVersion: true,
};

export function permissionsForRole(
  role: "owner" | "member" | "guest",
): GroupPermissions {
  switch (role) {
    case "owner":
      return OWNER_PERMISSIONS;
    case "member":
      return MEMBER_PERMISSIONS;
    case "guest":
      return GUEST_PERMISSIONS;
  }
}

/**
 * Verifies that `actor` may act inside `groupId`, returning the access context.
 * Throws AuthorizationError otherwise — callers should not catch it to fall
 * back to a wider query.
 */
export async function authorizeGroup(
  actor: Actor | null,
  groupId: string,
  options: { db?: Database; requireActive?: boolean } = {},
): Promise<GroupAccess> {
  if (!actor) {
    throw new AuthenticationRequiredError();
  }
  // Postgres refuses a malformed uuid with an error (22P02), which surfaces as
  // a 500. A malformed id names no group, so it is refused here, before any
  // query, with the same answer a well-formed id of an unseen group gets.
  if (!z.uuid().safeParse(groupId).success) {
    throw new AuthorizationError();
  }
  const db = options.db ?? getDb();

  if (actor.kind === "guest") {
    // A guest session names exactly one group. Any other target is a refusal,
    // never a lookup.
    if (actor.groupId !== groupId) {
      throw new AuthorizationError();
    }
    const [row] = await db
      .select({
        id: groups.id,
        name: groups.name,
        currencyMode: groups.currencyMode,
        baseCurrency: groups.baseCurrency,
        timezone: groups.timezone,
        archivedAt: groups.archivedAt,
        defaultSplit: groups.defaultSplit,
        creatorSeat: groups.createdByParticipantId,
        ownerId: groupMembers.id,
      })
      .from(groups)
      .leftJoin(
        groupMembers,
        and(
          eq(groupMembers.groupId, groups.id),
          eq(groupMembers.role, "owner"),
        ),
      )
      .where(eq(groups.id, groupId))
      .limit(1);

    if (!row) {
      throw new AuthorizationError();
    }
    const { creatorSeat, ownerId, ...group } = row;
    assertWritable(group.archivedAt, options.requireActive);

    return {
      groupId: group.id,
      actor,
      participantId: actor.participantId,
      role: "guest",
      permissions:
        ownerId === null && creatorSeat === actor.participantId
          ? CREATOR_GUEST_PERMISSIONS
          : GUEST_PERMISSIONS,
      group,
    };
  }

  // A pinned key names exactly one group, and — like the guest branch above —
  // any other target is a refusal rather than a lookup. Before the query, so
  // that a key cannot be used to find out which group ids exist.
  if (actor.tokenGroupId !== undefined && actor.tokenGroupId !== groupId) {
    throw new AuthorizationError();
  }

  const [membership] = await db
    .select({
      role: groupMembers.role,
      participantId: groupMembers.participantId,
      displayName: participants.displayName,
      id: groups.id,
      name: groups.name,
      currencyMode: groups.currencyMode,
      baseCurrency: groups.baseCurrency,
      timezone: groups.timezone,
      archivedAt: groups.archivedAt,
      defaultSplit: groups.defaultSplit,
    })
    .from(groupMembers)
    .innerJoin(groups, eq(groups.id, groupMembers.groupId))
    .innerJoin(participants, eq(participants.id, groupMembers.participantId))
    .where(
      and(
        eq(groupMembers.groupId, groupId),
        eq(groupMembers.userId, actor.userId),
      ),
    )
    .limit(1);

  if (!membership) {
    // Deliberately identical to "group does not exist": membership is not
    // something an outsider should be able to probe for.
    throw new AuthorizationError();
  }
  assertWritable(membership.archivedAt, options.requireActive);

  return {
    groupId: membership.id,
    actor,
    participantId: membership.participantId,
    displayName: membership.displayName,
    role: membership.role,
    permissions: permissionsForRole(membership.role),
    group: {
      id: membership.id,
      name: membership.name,
      currencyMode: membership.currencyMode,
      baseCurrency: membership.baseCurrency,
      timezone: membership.timezone,
      archivedAt: membership.archivedAt,
      defaultSplit: membership.defaultSplit,
    },
  };
}

function assertWritable(
  archivedAt: Date | null,
  requireActive: boolean | undefined,
): void {
  if (requireActive && archivedAt !== null) {
    throw new AuthorizationError(
      "This group is archived. Restore it before making changes.",
      "groupArchived",
    );
  }
}

/**
 * What to call the actor in anything this group reads: a notification, an
 * Activity line, a reminder.
 */
export function nameInGroup(
  access: Pick<GroupAccess, "actor" | "displayName">,
): string {
  if (access.actor.kind === "guest") return access.actor.displayName;
  return access.displayName ?? access.actor.name;
}

/** Throws unless the access context grants `permission`. */
export function requirePermission(
  access: GroupAccess,
  permission: keyof GroupPermissions,
): void {
  if (!access.permissions[permission]) {
    throw new AuthorizationError(
      "You cannot do that in this group. Ask its owner.",
      "noPermission",
    );
  }
}
