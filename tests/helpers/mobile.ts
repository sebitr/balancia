import { IntlMessageFormat } from "intl-messageformat";
import type { GuestActor, UserActor } from "@/lib/security/authorization";
import { authorizeGroup, type GroupAccess } from "@/lib/security/authorization";
import {
  redeemInvitation,
  resolveGuestSession,
} from "@/lib/security/guest-session";
import { createApiToken } from "@/modules/api-tokens/service";
import { createInvitation } from "@/modules/groups/service";
import { createMember } from "@/modules/join/service";
import en from "../../messages/en.json";

/**
 * Asking a mobile route something, as whoever is asking.
 *
 * Each test file still mocks `@/lib/security/actor` itself, since a mock
 * belongs to the file that hoists it, and hands the holder it reads from here.
 */

export type Asker = UserActor | GuestActor | null;

type Handler = (request: Request, context: never) => Promise<Response>;

export interface Sent {
  readonly body?: unknown;
  /** The body as it is, for one that is not JSON. */
  readonly raw?: string;
  readonly key?: string;
  readonly query?: string;
  readonly params?: Record<string, string>;
}

export function mobileCaller(holder: { value: Asker }) {
  return async (
    handler: Handler,
    method: string,
    as: Asker,
    { body, raw, key, query = "", params = {} }: Sent = {},
  ) => {
    holder.value = as;
    const sent = raw ?? (body === undefined ? undefined : JSON.stringify(body));
    const response = await handler(
      new Request(`http://localhost/api/x${query}`, {
        method,
        headers: key ? { Authorization: `Bearer ${key}` } : {},
        ...(sent === undefined ? {} : { body: sent }),
      }),
      { params: Promise.resolve(params) } as never,
    );
    return { status: response.status, body: await response.json() };
  };
}

/** `getTranslations` over the shipped English catalogue. */
export async function englishTranslations(namespace: string) {
  const messages = (en as unknown as Record<string, Record<string, string>>)[
    namespace
  ];
  const t = (key: string, values?: Record<string, unknown>) =>
    new IntlMessageFormat(messages[key], "en").format(values) as string;
  t.has = (key: string) => key in messages;
  return t;
}

/** A second account in the group, by the group's own link. */
export async function joinGroup(
  groupId: string,
  user: UserActor,
): Promise<GroupAccess> {
  await createMember({
    groupId,
    userId: user.userId,
    displayName: user.name,
  });
  return authorizeGroup(user, groupId);
}

/** Whoever opens the personal link made for this seat. */
export async function guestAt(
  access: GroupAccess,
  participantId: string,
): Promise<GuestActor> {
  const link = await createInvitation(access, { participantId });
  const { token } = await redeemInvitation(link.token);
  return { kind: "guest", ...(await resolveGuestSession(token))! };
}

export async function keyFor(user: UserActor): Promise<string> {
  const { token } = await createApiToken(user.userId, {
    name: "Script",
    scope: "write",
  });
  return token;
}
