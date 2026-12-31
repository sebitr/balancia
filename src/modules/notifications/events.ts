import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import {
  expensePayers,
  expenseShares,
  groupMembers,
  notifications,
  participants,
} from "@/lib/db/schema";
import { nameInGroup, type GroupAccess } from "@/lib/security/authorization";
import { recordNotifications } from "./service";
import type { NotificationType } from "./types";

/**
 * The bridge between domain services and the notification module.
 *
 * Services call these instead of assembling drafts by hand, so the rules that
 * decide *who hears about what* live in one place: the audience for a money
 * change is the people whose money it is, and never the person who made it.
 *
 * Every function takes the caller's transaction and returns the ids it wrote.
 * The caller pushes them with `dispatchNotifications` once that transaction
 * has committed — never inside it.
 */

/** Who the actor is, for "do not notify me about my own doing". */
function actingUserId(access: GroupAccess): string | null {
  return access.actor.kind === "user" ? access.actor.userId : null;
}

/** The payload's marker for a change an AI assistant made on `/mcp`. */
function viaAssistantOf(access: GroupAccess): { viaAssistant?: true } {
  return access.actor.kind === "user" && access.actor.viaAssistant
    ? { viaAssistant: true }
    : {};
}

/** Everyone who paid for, or owes a share of, an expense. */
export async function participantsOfExpense(
  tx: Database,
  expenseId: string,
): Promise<string[]> {
  const payers = await tx
    .select({ participantId: expensePayers.participantId })
    .from(expensePayers)
    .where(eq(expensePayers.expenseId, expenseId));
  const shares = await tx
    .select({ participantId: expenseShares.participantId })
    .from(expenseShares)
    .where(eq(expenseShares.expenseId, expenseId));

  return [
    ...new Set([
      ...payers.map((row) => row.participantId),
      ...shares.map((row) => row.participantId),
    ]),
  ];
}

export interface ExpenseNotificationInput {
  readonly type: Extract<
    NotificationType,
    "expense.created" | "expense.updated" | "expense.deleted"
  >;
  readonly expenseId: string;
  readonly description: string;
  readonly amount: bigint;
  readonly currency: string;
  /** Payers and share-holders. For an edit, the old and new sets together. */
  readonly participantIds: readonly string[];
}

export async function recordExpenseNotification(
  tx: Database,
  access: GroupAccess,
  input: ExpenseNotificationInput,
): Promise<string[]> {
  return recordNotifications(tx, {
    type: input.type,
    groupId: access.groupId,
    entityType: "expense",
    entityId: input.expenseId,
    actorLabel: nameInGroup(access),
    participantIds: input.participantIds,
    excludeUserId: actingUserId(access),
    payload: {
      kind: "expense",
      ...viaAssistantOf(access),
      groupName: access.group.name,
      description: input.description,
      amount: input.amount.toString(),
      currency: input.currency,
    },
  });
}

/**
 * An entry that was put back takes the news of its deletion with it.
 *
 * Read or not: either way the line says something is gone that is in the list.
 * Nothing is sent in its place, because two contradictory alerts seconds apart
 * tell the reader less than one did, and Activity keeps both. A push that has
 * already left cannot be called back; one that has not is never sent.
 */
export async function retireDeletionNotices(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly type: Extract<
      NotificationType,
      "expense.deleted" | "settlement.deleted"
    >;
    readonly entityId: string;
  },
): Promise<void> {
  await tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.groupId, input.groupId),
        eq(notifications.type, input.type),
        eq(notifications.entityId, input.entityId),
      ),
    );
}

export interface SettlementNotificationInput {
  readonly type: Extract<
    NotificationType,
    "settlement.created" | "settlement.updated" | "settlement.deleted"
  >;
  readonly settlementId: string;
  readonly fromParticipantId: string;
  readonly toParticipantId: string;
  readonly amount: bigint;
  readonly currency: string;
}

/**
 * A payment reads differently depending on which end of it you are, so it
 * produces one draft per side rather than one neutrally-worded draft for both.
 */
export async function recordSettlementNotification(
  tx: Database,
  access: GroupAccess,
  input: SettlementNotificationInput,
): Promise<string[]> {
  const names = await tx
    .select({ id: participants.id, displayName: participants.displayName })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, access.groupId),
        inArray(participants.id, [
          input.fromParticipantId,
          input.toParticipantId,
        ]),
      ),
    );
  const nameOf = new Map(names.map((row) => [row.id, row.displayName]));

  const sides = [
    {
      // The recipient of the money.
      participantId: input.toParticipantId,
      direction: "incoming" as const,
      counterpartName: nameOf.get(input.fromParticipantId) ?? "",
    },
    {
      // The one who paid.
      participantId: input.fromParticipantId,
      direction: "outgoing" as const,
      counterpartName: nameOf.get(input.toParticipantId) ?? "",
    },
  ];

  const created: string[] = [];
  for (const side of sides) {
    const ids = await recordNotifications(tx, {
      type: input.type,
      groupId: access.groupId,
      entityType: "settlement",
      entityId: input.settlementId,
      actorLabel: nameInGroup(access),
      participantIds: [side.participantId],
      excludeUserId: actingUserId(access),
      payload: {
        kind: "settlement",
        ...viaAssistantOf(access),
        groupName: access.group.name,
        amount: input.amount.toString(),
        currency: input.currency,
        direction: side.direction,
        counterpartName: side.counterpartName,
      },
    });
    created.push(...ids);
  }
  return created;
}

export interface RecurringNotificationInput {
  readonly groupId: string;
  readonly groupName: string;
  readonly expenseId: string;
  readonly description: string;
  readonly amount: bigint;
  readonly currency: string;
  readonly participantIds: readonly string[];
  /**
   * The person who set the series up, when it is their request making it.
   *
   * Whatever had already come due by then is generated as they save, in front
   * of them — see `setUpRecurringExpense` — and that much is their own doing.
   */
  readonly excludeUserId?: string | null;
}

/**
 * A generated recurring expense has no actor: the schedule did it, and there
 * is nobody to leave out of the audience — except the occurrences made while
 * somebody is saving the series, which leave that somebody out.
 */
export async function recordRecurringNotification(
  tx: Database,
  input: RecurringNotificationInput,
): Promise<string[]> {
  return recordNotifications(tx, {
    type: "recurring.generated",
    groupId: input.groupId,
    entityType: "expense",
    entityId: input.expenseId,
    actorLabel: null,
    participantIds: input.participantIds,
    excludeUserId: input.excludeUserId ?? null,
    payload: {
      kind: "recurring",
      groupName: input.groupName,
      description: input.description,
      amount: input.amount.toString(),
      currency: input.currency,
    },
  });
}

/**
 * Tells whoever set a series up that it adds nothing any more, or the owner
 * when that person has no account here: the ones who can do something about it.
 */
export async function recordRecurringStoppedNotification(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly groupName: string;
    readonly recurringExpenseId: string;
    readonly description: string;
    /** Who left. */
    readonly names: readonly string[];
    readonly createdByParticipantId: string | null;
  },
): Promise<string[]> {
  const members = await tx
    .select({
      userId: groupMembers.userId,
      participantId: groupMembers.participantId,
      role: groupMembers.role,
    })
    .from(groupMembers)
    .where(eq(groupMembers.groupId, input.groupId));
  const told =
    members.find((one) => one.participantId === input.createdByParticipantId) ??
    members.find((one) => one.role === "owner");
  if (!told) return [];

  return recordNotifications(tx, {
    type: "recurring.stopped",
    groupId: input.groupId,
    entityType: "recurring_expense",
    entityId: input.recurringExpenseId,
    actorLabel: null,
    userIds: [told.userId],
    payload: {
      kind: "recurringStopped",
      groupName: input.groupName,
      description: input.description,
      names: input.names,
    },
  });
}

export interface ImportNotificationInput {
  readonly groupId: string;
  readonly groupName: string;
  readonly importRunId: string;
  /** The person who started it — the only one waiting for the answer. */
  readonly userId: string;
  readonly imported: number;
  readonly skipped: number;
  readonly failed: number;
}

/**
 * Imports notify their initiator, not the group.
 *
 * The work is queued and finishes minutes later in the worker, so the person
 * who started it is the one with an unanswered question. Everyone else finds
 * out through the expenses the import created.
 */
export async function recordImportNotification(
  tx: Database,
  input: ImportNotificationInput,
): Promise<string[]> {
  return recordNotifications(tx, {
    type: "import.completed",
    groupId: input.groupId,
    entityType: "import",
    entityId: input.importRunId,
    actorLabel: null,
    userIds: [input.userId],
    payload: {
      kind: "import",
      groupName: input.groupName,
      imported: input.imported,
      skipped: input.skipped,
      failed: input.failed,
    },
  });
}

/**
 * A request for a seat, told to the account it names.
 *
 * Neither this nor the answer below is handed to `dispatchNotifications`: the
 * delivery sweep pushes them a couple of minutes later (`SWEEP_DELAY_MS`). The
 * gesture that wrote each one has an Undo on screen for eight seconds, and a
 * request withdrawn in that time — or a "Not me" taken back — deletes its row
 * before anything has left for a lock screen. The inbox shows it at once.
 */
export async function recordSeatRequestNotification(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly groupName: string;
    readonly invitationId: string;
    readonly invitedUserId: string;
    readonly inviterLabel: string;
    readonly seatName: string;
    /** A guest seat already in the group (D2), not one made by picking. */
    readonly existingSeat?: boolean;
    /** A place in a copy made from an earlier version of another group. */
    readonly copyOf?: { readonly name: string; readonly asOf: string };
  },
): Promise<string[]> {
  return recordNotifications(tx, {
    type: "invitation.received",
    groupId: input.groupId,
    entityType: "guest_invitation",
    entityId: input.invitationId,
    actorLabel: input.inviterLabel,
    userIds: [input.invitedUserId],
    payload: {
      kind: "invitation",
      groupName: input.groupName,
      seatName: input.seatName,
      ...(input.existingSeat ? { existingSeat: true } : {}),
      ...(input.copyOf
        ? { copyOf: { name: input.copyOf.name, asOf: input.copyOf.asOf } }
        : {}),
    },
  });
}

/** "Not me", told to whoever sent the request, if they are still in the group. */
export async function recordSeatDeclinedNotification(
  tx: Database,
  input: {
    readonly groupId: string;
    readonly groupName: string;
    readonly invitationId: string;
    readonly inviterUserId: string;
    readonly seatName: string;
  },
): Promise<string[]> {
  const [inviter] = await tx
    .select({ id: participants.id })
    .from(participants)
    .where(
      and(
        eq(participants.groupId, input.groupId),
        eq(participants.userId, input.inviterUserId),
        isNull(participants.removedAt),
      ),
    )
    .limit(1);
  if (!inviter) return [];

  return recordNotifications(tx, {
    type: "invitation.declined",
    groupId: input.groupId,
    entityType: "guest_invitation",
    entityId: input.invitationId,
    // The name the inviter gave the seat, not the account's own: what they
    // are told is no more than what they already wrote.
    actorLabel: input.seatName,
    userIds: [input.inviterUserId],
    payload: {
      kind: "invitationDeclined",
      groupName: input.groupName,
      seatName: input.seatName,
    },
  });
}

/**
 * A request that will never be answered takes its "added you" row with it.
 *
 * Called wherever an invitation is revoked on the group's side — the seat
 * removed, a personal link made over the request — so a withdrawn request
 * neither sits in the badge nor reaches a lock screen when the sweep comes by.
 */
export async function retireSeatRequestNotifications(
  tx: Database,
  invitationIds: readonly string[],
): Promise<void> {
  if (invitationIds.length === 0) return;
  await tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.type, "invitation.received"),
        inArray(notifications.entityId, [...invitationIds]),
      ),
    );
}

/**
 * A merge of two places waiting for the reader's answer: the account holder's
 * (`merge.requested`, an owner started it) or an owner's
 * (`merge.confirm_requested`, the account holder's merge has a conflict).
 *
 * Its own kind, never a seat request: the seat request refuses, on purpose, a
 * request into a group where the reader already has a place, and a merge is
 * exactly that. The card in the inbox is read from `place_merges`
 * (`listWaitingMerges`); this row is for the badge and the lock screen, and
 * goes when the merge is answered (`retireMergeRequestNotifications`).
 */
export async function recordMergeRequestNotification(
  tx: Database,
  input: {
    readonly type: Extract<
      NotificationType,
      "merge.requested" | "merge.confirm_requested"
    >;
    readonly groupId: string;
    readonly groupName: string;
    readonly mergeId: string;
    readonly userIds: readonly string[];
    /** Who asked, by their name in the group. */
    readonly actorLabel: string;
    readonly keptName: string;
    readonly mergedName: string;
    /** Asked before, and only put back: see `NotificationDraft`. */
    readonly alreadyTold?: boolean;
  },
): Promise<string[]> {
  if (input.userIds.length === 0) return [];
  return recordNotifications(tx, {
    type: input.type,
    groupId: input.groupId,
    entityType: "place_merge",
    entityId: input.mergeId,
    actorLabel: input.actorLabel,
    userIds: input.userIds,
    alreadyTold: input.alreadyTold,
    payload: {
      kind: "merge",
      groupName: input.groupName,
      keptName: input.keptName,
      mergedName: input.mergedName,
    },
  });
}

/**
 * Somebody leaving a group takes their own unanswered merge requests about it
 * with them: `listWaitingMerges` no longer draws them the card, so the badge
 * must not go on counting it.
 */
export async function retireMergeRequestsOf(
  tx: Database,
  input: { readonly groupId: string; readonly userId: string },
): Promise<void> {
  await tx
    .delete(notifications)
    .where(
      and(
        inArray(notifications.type, [
          "merge.requested",
          "merge.confirm_requested",
        ]),
        eq(notifications.groupId, input.groupId),
        eq(notifications.userId, input.userId),
      ),
    );
}

/** An answered merge takes its rows with it, so the badge counts no card. */
export async function retireMergeRequestNotifications(
  tx: Database,
  mergeIds: readonly string[],
): Promise<void> {
  if (mergeIds.length === 0) return;
  await tx
    .delete(notifications)
    .where(
      and(
        inArray(notifications.type, [
          "merge.requested",
          "merge.confirm_requested",
        ]),
        inArray(notifications.entityId, [...mergeIds]),
      ),
    );
}

export interface CommentNotificationInput {
  readonly commentId: string;
  readonly expenseId: string;
  /** The entry's. */
  readonly description: string;
  /** The places the text names, as it names them. */
  readonly mentionedIds: readonly string[];
  /** Whoever wrote what this answers. */
  readonly answeredId: string | null;
  /** Never told, whoever is acting: an owner can put back somebody else's. */
  readonly authorId: string | null;
  /** The people in the entry too, and not only who the text is addressed to. */
  readonly everyone: boolean;
  /** Told before, and only put back in the inbox: nothing leaves the server. */
  readonly alreadyTold?: boolean;
}

/**
 * Tells people about a comment, each of them once and for the closest reason:
 * it names them, or else it answers them, or else they are in the entry.
 *
 * Asked again about the same comment, by an edit or an Undo, it leaves out
 * whoever still has a line about it.
 */
export async function recordCommentNotifications(
  tx: Database,
  access: GroupAccess,
  input: CommentNotificationInput,
): Promise<string[]> {
  // A place folded into another is told as the place that was kept.
  const places = await tx
    .select({
      id: participants.id,
      keptId: participants.mergedIntoId,
      userId: participants.userId,
    })
    .from(participants)
    .where(eq(participants.groupId, access.groupId));
  const kept = new Map(places.map((one) => [one.id, one.keptId ?? one.id]));
  const accountOf = new Map(places.map((one) => [one.id, one.userId]));

  const told = await tx
    .select({ userId: notifications.userId })
    .from(notifications)
    .where(
      and(
        eq(notifications.entityType, "comment"),
        eq(notifications.entityId, input.commentId),
      ),
    );
  const seen = new Set(told.map((row) => row.userId));
  if (input.authorId) {
    const author = accountOf.get(kept.get(input.authorId) ?? "");
    if (author) seen.add(author);
  }

  const reasons = [
    { type: "comment.mentioned", ids: input.mentionedIds },
    {
      type: "comment.replied",
      ids: input.answeredId ? [input.answeredId] : [],
    },
    {
      type: "comment.created",
      ids: input.everyone
        ? await participantsOfExpense(tx, input.expenseId)
        : [],
    },
  ] as const satisfies readonly {
    type: NotificationType;
    ids: readonly string[];
  }[];

  const created: string[] = [];
  for (const { type, ids } of reasons) {
    const participantIds: string[] = [];
    for (const id of ids) {
      const place = kept.get(id);
      const account = place && accountOf.get(place);
      if (!account || seen.has(account)) continue;
      seen.add(account);
      participantIds.push(place);
    }
    if (participantIds.length === 0) continue;
    created.push(
      ...(await recordNotifications(tx, {
        type,
        groupId: access.groupId,
        entityType: "comment",
        entityId: input.commentId,
        actorLabel: nameInGroup(access),
        participantIds,
        excludeUserId: actingUserId(access),
        alreadyTold: input.alreadyTold,
        payload: {
          kind: "comment",
          groupName: access.group.name,
          expenseId: input.expenseId,
          description: input.description,
        },
      })),
    );
  }

  if (input.alreadyTold && created.length > 0) {
    await tx
      .update(notifications)
      .set({ pushedAt: new Date() })
      .where(inArray(notifications.id, created));
  }
  return created;
}

/**
 * A comment taken back takes the news of it along, where nobody has read it.
 * A line somebody has looked at is a record of what they saw.
 */
export async function retireCommentNotices(
  tx: Database,
  commentId: string,
): Promise<void> {
  await tx
    .delete(notifications)
    .where(
      and(
        eq(notifications.entityType, "comment"),
        eq(notifications.entityId, commentId),
        isNull(notifications.readAt),
      ),
    );
}
