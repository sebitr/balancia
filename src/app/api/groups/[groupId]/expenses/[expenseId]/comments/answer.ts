import "server-only";
import type { z } from "zod";
import {
  invalidInput,
  isUuid,
  mobileApiError,
  noStore,
  readJsonBody,
  refuseKeys,
} from "@/app/api/mobile";
import { getCurrentActor } from "@/lib/security/actor";
import { authorizeGroup, type GroupAccess } from "@/lib/security/authorization";
import type { ApiRoute } from "@/modules/api-tokens/scope";
import { listComments } from "@/modules/comments/service";

/**
 * The comments as they stand, and whether this reader may add to them: the
 * same two things the web's entry page works out for itself.
 */
export async function commentsAnswer(access: GroupAccess, expenseId: string) {
  return {
    comments: await listComments(access, expenseId),
    writable: access.participantId !== null && access.group.archivedAt === null,
  };
}

interface CommentWrite<T> {
  readonly route: ApiRoute;
  readonly method: string;
  /** What the request has to send, for a write that sends something. */
  readonly schema?: z.ZodType<T>;
  readonly write: (access: GroupAccess, input: T) => Promise<void>;
  readonly status?: number;
}

/**
 * One write about an entry, by the rules of `change` in
 * `modules/comments/actions.ts`: an active group, and the comments as they
 * stand afterwards for an answer, whatever was written.
 */
export async function answerCommentWrite<T = undefined>(
  request: Request,
  params: {
    readonly groupId: string;
    readonly expenseId: string;
    readonly commentId?: string;
  },
  { route, method, schema, write, status }: CommentWrite<T>,
): Promise<Response> {
  const { groupId, expenseId } = params;
  if (!Object.values(params).every(isUuid)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }
  try {
    refuseKeys(request, route, method);
    let input = undefined as T;
    if (schema) {
      const body = await readJsonBody(request);
      if (body === undefined) {
        return noStore({ error: "Send a JSON body." }, { status: 400 });
      }
      const parsed = schema.safeParse(body);
      if (!parsed.success) return invalidInput(parsed.error);
      input = parsed.data;
    }
    const access = await authorizeGroup(
      await getCurrentActor(groupId),
      groupId,
      { requireActive: true },
    );
    await write(access, input);
    return noStore(await commentsAnswer(access, expenseId), { status });
  } catch (error) {
    return mobileApiError(error, `${route} ${method}`, { ...params });
  }
}
