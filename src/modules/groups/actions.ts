"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  actionError,
  requireGroupAccess,
  runAction,
  type ActionResult,
} from "@/lib/actions";
import { z } from "zod";
import { getClientIp, getCurrentUser } from "@/lib/security/actor";
import { redeemInvitation } from "@/lib/security/guest-session";
import { consumeRateLimit, RateLimitedError } from "@/lib/security/rate-limit";
import { keepGuestSession } from "@/modules/guests/device";
import {
  addParticipantSchema,
  createGroupSchema,
  createInvitationSchema,
  groupSplitDefaultSchema,
  updateGroupSchema,
} from "./schemas";
import {
  addParticipant,
  createGroup,
  createGroupAsGuest,
  createInvitation,
  deleteGroup,
  leaveGroup,
  removeParticipant,
  restoreParticipant,
  revokeInvitation,
  setGroupArchived,
  setGroupSplitDefault,
  updateGroup,
  updateParticipant,
} from "./service";
import { getEnv } from "@/lib/env";
import {
  addKnownPerson,
  listKnownPeople,
  requestLinkForSeat,
  withdrawSeatLinkRequest,
  type KnownPerson,
} from "./known-people";

/**
 * Server Actions for groups, participants and invitations.
 *
 * Each one validates its input, resolves an authorized actor, then calls a
 * domain service. No business logic lives here.
 */

export interface CreatedGroupResult {
  readonly groupId: string;
  /** Shown by the screen that replaces the create sheet. */
  readonly invite: { readonly url: string; readonly expiresAt: string | null };
}

const startGroupAsGuestSchema = z.object({
  groupName: createGroupSchema.shape.name,
  displayName: createGroupSchema.shape.ownerDisplayName,
  timezone: createGroupSchema.shape.timezone,
  baseCurrency: createGroupSchema.shape.baseCurrency,
});

/**
 * Starts a group with no account behind it, from the cold welcome.
 *
 * Open on the same terms as registration: an instance that has closed its
 * door to new accounts has closed it to new groups from strangers too. The
 * creator leaves with a guest session for the group, exactly as somebody
 * opening a personal invitation would, and the checklist's "claim your
 * account" row is how it becomes theirs to keep.
 */
export async function startGroupAsGuestAction(
  input: unknown,
): Promise<ActionResult<CreatedGroupResult>> {
  const parsed = startGroupAsGuestSchema.safeParse(input);
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }
  if (!getEnv().ALLOW_REGISTRATION) {
    return actionError("Registration is closed on this instance.");
  }

  const result = await runAction("groups.startAsGuest", async () => {
    const limit = await consumeRateLimit("guestGroup", await getClientIp());
    if (!limit.allowed) throw new RateLimitedError(limit.retryAfterSeconds);

    const created = await createGroupAsGuest({
      name: parsed.data.groupName,
      displayName: parsed.data.displayName,
      timezone: parsed.data.timezone,
      baseCurrency: parsed.data.baseCurrency ?? "EUR",
    });

    const redeemed = await redeemInvitation(created.invitationToken);
    await keepGuestSession(redeemed);

    return {
      groupId: created.id,
      invite: {
        url: created.invite.url,
        expiresAt: created.invite.expiresAt?.toISOString() ?? null,
      },
    };
  });

  return result;
}

export async function createGroupAction(
  formData: FormData,
): Promise<ActionResult<CreatedGroupResult>> {
  const user = await getCurrentUser();
  if (!user) {
    return actionError("Sign in to create a group.");
  }

  const parsed = createGroupSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") ?? "",
    icon: formData.get("icon") ?? "",
    iconColor: formData.get("iconColor") ?? "",
    currencyMode: formData.get("currencyMode"),
    baseCurrency: formData.get("baseCurrency") || undefined,
    timezone: formData.get("timezone"),
    ownerDisplayName: formData.get("ownerDisplayName") || user.name,
    // One field repeated per person, so the form still submits without
    // JavaScript. Blank entries are dropped rather than rejected.
    participantNames: formData
      .getAll("participantNames")
      .map((value) => String(value))
      .filter((value) => value.trim() !== ""),
    knownPeople: [
      ...new Set(formData.getAll("knownPeople").map((value) => String(value))),
    ],
  });
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }

  const result = await runAction("groups.create", async () => {
    const created = await createGroup(user, parsed.data);
    return {
      groupId: created.id,
      invite: {
        url: created.invite.url,
        expiresAt: created.invite.expiresAt?.toISOString() ?? null,
      },
    };
  });

  if (result.ok) {
    revalidatePath("/dashboard");
  }
  return result;
}

export async function updateGroupAction(
  groupId: string,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = updateGroupSchema.safeParse({
    name: formData.get("name"),
    description: formData.get("description") ?? "",
    // The settings form owns the icon now, and always says what it should be.
    // A caller that stays silent still leaves whatever is stored alone —
    // `updateGroup` reads absent and empty as different things.
    icon: formData.get("icon") ?? undefined,
    iconColor: formData.get("iconColor") ?? undefined,
    timezone: formData.get("timezone"),
  });
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }

  const result = await runAction("groups.update", async () => {
    const access = await requireGroupAccess(groupId);
    await updateGroup(access, parsed.data);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}`);
    revalidatePath(`/groups/${groupId}/settings`);
  }
  return result;
}

/**
 * Remember — or forget — how this group splits things.
 *
 * Written from the split sheet rather than from settings, because that is
 * where the split it describes has just been built and where "always split
 * like this" makes sense as a question. Null clears it.
 *
 * It is a suggestion the next entry seeds from, so any member may set it: the
 * permission that matters is being in the group, which `requireGroupAccess`
 * already establishes.
 */
export async function setGroupSplitDefaultAction(
  groupId: string,
  split: unknown,
): Promise<ActionResult> {
  const parsed = groupSplitDefaultSchema.safeParse(split);
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the split.");
  }

  const result = await runAction("groups.setSplitDefault", async () => {
    const access = await requireGroupAccess(groupId);
    await setGroupSplitDefault(access, parsed.data);
  });

  if (result.ok) revalidatePath(`/groups/${groupId}`);
  return result;
}

/**
 * Checked at runtime rather than trusted from the signature: an action is an
 * endpoint, and `"false"` is truthy — a caller sending the word archived the
 * group it asked to bring back, and recorded the string in its history.
 */
const setGroupArchivedSchema = z.object({
  groupId: z.uuid(),
  archived: z.boolean(),
});

export async function setGroupArchivedAction(
  groupId: string,
  archived: boolean,
): Promise<ActionResult> {
  const parsed = setGroupArchivedSchema.safeParse({ groupId, archived });
  if (!parsed.success) {
    const t = await getTranslations("serverErrors");
    return actionError(t("malformedRequest"));
  }

  const result = await runAction("groups.archive", async () => {
    const access = await requireGroupAccess(parsed.data.groupId);
    await setGroupArchived(access, parsed.data.archived);
  });

  if (result.ok) {
    revalidatePath("/dashboard");
    revalidatePath(`/groups/${groupId}`);
  }
  return result;
}

export async function deleteGroupAction(
  groupId: string,
): Promise<ActionResult> {
  const result = await runAction("groups.delete", async () => {
    const access = await requireGroupAccess(groupId);
    await deleteGroup(access);
  });

  if (!result.ok) return result;
  revalidatePath("/dashboard");
  redirect("/dashboard");
}

export async function addParticipantAction(
  groupId: string,
  formData: FormData,
): Promise<ActionResult<{ participantId: string }>> {
  const parsed = addParticipantSchema.safeParse({
    displayName: formData.get("displayName"),
    email: formData.get("email") ?? "",
  });
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }

  // The new id is returned because "add them and create their link" is one
  // gesture on the People screen: the caller needs someone to issue it for.
  const result = await runAction("participants.add", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const participantId = await addParticipant(access, parsed.data);
    return { participantId };
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
    revalidatePath(`/groups/${groupId}`);
  }
  return result;
}

/**
 * "From your groups": who the reader may pick, for one group or for a group
 * not made yet (`groupId` null, the new-group sheet).
 *
 * A member is offered guests alone: adding a name is theirs, and a request to
 * an account is the owner's. Empty, rather than refused, for a reader who may
 * add nobody, so every surface can ask without knowing the rule.
 */
export async function listKnownPeopleAction(
  groupId: string | null,
): Promise<ActionResult<{ people: KnownPerson[] }>> {
  return runAction("participants.known", async () => {
    if (groupId === null) {
      const user = await getCurrentUser();
      if (!user) return { people: [] };
      return { people: await listKnownPeople(user.userId) };
    }
    const access = await requireGroupAccess(groupId, { requireActive: true });
    if (
      access.actor.kind !== "user" ||
      !access.permissions.manageParticipants
    ) {
      return { people: [] };
    }
    return {
      people: await listKnownPeople(access.actor.userId, {
        forGroupId: access.groupId,
        accounts: access.permissions.manageInvitations,
      }),
    };
  });
}

/**
 * Picking somebody from "From your groups": a seat at once, and a request to
 * the account behind it. The seat becomes theirs only when they accept. A
 * guest has no account, so nobody is `asked`.
 */
export async function addKnownPersonAction(
  groupId: string,
  handle: string,
): Promise<
  ActionResult<{ participantId: string; displayName: string; asked: boolean }>
> {
  const result = await runAction("participants.addKnown", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const seat = await addKnownPerson(access, String(handle));
    // Deliberately not dispatched: the sweep pushes it once the Undo beside
    // this gesture has had its chance (see `recordSeatRequestNotification`).
    return {
      participantId: seat.participantId,
      displayName: seat.displayName,
      asked: seat.invitationId !== null,
    };
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
    revalidatePath(`/groups/${groupId}`);
  }
  return result;
}

/**
 * "Ask someone to take this place", on a guest seat (board D2): a request to
 * the account the owner picked. Nothing is linked until that account accepts.
 */
export async function askToLinkSeatAction(
  groupId: string,
  participantId: string,
  handle: string,
): Promise<ActionResult<{ askedName: string }>> {
  const result = await runAction("participants.askToLink", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const request = await requestLinkForSeat(access, {
      participantId: String(participantId),
      handle: String(handle),
    });
    // The id of the request stays on the server; Undo names the seat.
    return { askedName: request.askedName };
  });
  if (result.ok) revalidatePath(`/groups/${groupId}/members`);
  return result;
}

/** The Undo on that toast, and "Withdraw the request" while it waits. */
export async function withdrawSeatLinkRequestAction(
  groupId: string,
  participantId: string,
): Promise<ActionResult> {
  const result = await runAction(
    "participants.withdrawLinkRequest",
    async () => {
      const access = await requireGroupAccess(groupId);
      await withdrawSeatLinkRequest(access, String(participantId));
    },
  );
  if (result.ok) revalidatePath(`/groups/${groupId}/members`);
  return result;
}

export async function updateParticipantAction(
  groupId: string,
  participantId: string,
  formData: FormData,
): Promise<ActionResult> {
  const parsed = addParticipantSchema.safeParse({
    displayName: formData.get("displayName"),
    email: formData.get("email") ?? "",
  });
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }

  const result = await runAction("participants.update", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await updateParticipant(access, participantId, parsed.data);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
  }
  return result;
}

export async function removeParticipantAction(
  groupId: string,
  participantId: string,
): Promise<ActionResult> {
  const result = await runAction("participants.remove", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await removeParticipant(access, participantId);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
    revalidatePath(`/groups/${groupId}`);
  }
  return result;
}

/**
 * The reader taking themselves out of the group.
 *
 * Takes no participant: the service removes the row the caller's own access
 * was verified for, and nothing a request sends can point it anywhere else.
 * Only the dashboard is revalidated. The screen this is pressed on is one the
 * reader can no longer open, so re-rendering it would only draw a refusal;
 * the caller navigates away instead.
 */
export async function leaveGroupAction(groupId: string): Promise<ActionResult> {
  const result = await runAction("participants.leave", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await leaveGroup(access);
  });

  if (result.ok) revalidatePath("/dashboard");
  return result;
}

/**
 * Undo for the removal above: offered on its toast for a few seconds, and on
 * the removal's line in the group's Activity for as long as it stands.
 */
export async function restoreParticipantAction(
  groupId: string,
  participantId: string,
): Promise<ActionResult> {
  const result = await runAction("participants.restore", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    await restoreParticipant(access, participantId);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
    revalidatePath(`/groups/${groupId}`);
  }
  return result;
}

export interface InvitationLinkResult {
  /** Full URL, shown once. The server keeps only a hash of the token. */
  readonly url: string;
  readonly expiresAt: string | null;
}

export async function createInvitationAction(
  groupId: string,
  formData: FormData,
): Promise<ActionResult<InvitationLinkResult>> {
  const expiresRaw = formData.get("expiresInDays");
  const parsed = createInvitationSchema.safeParse({
    participantId: formData.get("participantId"),
    expiresInDays:
      expiresRaw && expiresRaw !== "never" ? expiresRaw : undefined,
  });
  if (!parsed.success) {
    return actionError(parsed.error.issues[0]?.message ?? "Check the form.");
  }

  const result = await runAction("invitations.create", async () => {
    const access = await requireGroupAccess(groupId, { requireActive: true });
    const invitation = await createInvitation(access, parsed.data);
    const env = getEnv();
    return {
      url: `${env.appOrigin}/join/${invitation.token}`,
      expiresAt: invitation.expiresAt?.toISOString() ?? null,
    };
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
  }
  return result;
}

export async function revokeInvitationAction(
  groupId: string,
  participantId: string,
): Promise<ActionResult> {
  const result = await runAction("invitations.revoke", async () => {
    const access = await requireGroupAccess(groupId);
    await revokeInvitation(access, participantId);
  });

  if (result.ok) {
    revalidatePath(`/groups/${groupId}/members`);
  }
  return result;
}
