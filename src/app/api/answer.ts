import "server-only";
import { NextResponse } from "next/server";
import type { z } from "zod";
import {
  invalidInput,
  isUuid,
  mobileApiError,
  noStore,
  readJsonBody,
  refuseKeys,
} from "@/app/api/mobile";
import { describeError } from "@/lib/server-errors";
import { getCurrentActor, getCurrentUser } from "@/lib/security/actor";
import {
  authorizeGroup,
  type GroupAccess,
  type UserActor,
} from "@/lib/security/authorization";
import type { ApiRoute } from "@/modules/api-tokens/scope";

/**
 * One request to a route no API key may reach, start to finish.
 *
 * What these routes have in common is everything but the one call each of them
 * makes: ids that are not ids are nobody's, a key is refused before a cookie is
 * read, a body that does not parse is input rather than a crash, and a refusal
 * is worded for the person who reads it. So a route says who may ask and what
 * to call, and the order of the rest is decided here once.
 */
interface Question<T> {
  readonly route: ApiRoute;
  readonly method: string;
  /** The ids in the path. One that is no UUID is a 404 before any query. */
  readonly ids?: Readonly<Record<string, string>>;
  /** What the body has to hold, for a request that sends one. */
  readonly schema?: z.ZodType<T>;
  /** For a schema whose messages are keys rather than sentences. */
  readonly describeIssue?: (message: string | undefined) => Promise<string>;
  readonly status?: number;
}

/** A question only a signed-in account has an answer to. */
export async function answerAsUser<T = undefined>(
  request: Request,
  question: Question<T>,
  run: (user: UserActor, input: T) => Promise<unknown>,
): Promise<Response> {
  return answer(request, question, async (input) => {
    const user = await getCurrentUser();
    if (!user) {
      return noStore({ error: "Sign in to continue." }, { status: 401 });
    }
    return run(user, input);
  });
}

/**
 * A question about one group, asked by anybody in it. What a guest may not do
 * is the service's to refuse, as it is for the matching Server Action.
 */
export async function answerInGroup<T = undefined>(
  request: Request,
  question: Question<T> & {
    readonly ids: Readonly<Record<string, string>> & {
      readonly groupId: string;
    };
    /** Refuse an archived group, as every write but a few does. */
    readonly requireActive?: boolean;
  },
  run: (access: GroupAccess, input: T) => Promise<unknown>,
): Promise<Response> {
  return answer(request, question, async (input) => {
    const { groupId } = question.ids;
    const access = await authorizeGroup(
      await getCurrentActor(groupId),
      groupId,
      { requireActive: question.requireActive ?? false },
    );
    return run(access, input);
  });
}

/** `run` answers with what to send, or with a Response of its own. */
async function answer<T>(
  request: Request,
  { route, method, ids = {}, schema, describeIssue, status }: Question<T>,
  run: (input: T) => Promise<unknown>,
): Promise<Response> {
  if (!Object.values(ids).every(isUuid)) {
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
      if (!parsed.success) {
        return describeIssue
          ? noStore(
              { error: await describeIssue(parsed.error.issues[0]?.message) },
              { status: 422 },
            )
          : invalidInput(parsed.error);
      }
      input = parsed.data;
    }
    const result = await run(input);
    return result instanceof Response ? result : noStore(result, { status });
  } catch (error) {
    return worded(error, mobileApiError(error, `${route} ${method}`, ids));
  }
}

/**
 * The refusal in the reader's language, where it is the service's own sentence.
 *
 * `mobileApiError` decides the status and whether anything may be said at all.
 * Only an answer that quotes the error is put into other words: "Not found."
 * and "Unavailable." say nothing about why, and must go on saying nothing.
 */
async function worded(
  error: unknown,
  response: NextResponse,
): Promise<Response> {
  if (!(error instanceof Error)) return response;
  const body: unknown = await response.clone().json();
  if ((body as { error?: unknown }).error !== error.message) return response;
  return NextResponse.json(
    { ...(body as object), error: await describeError(error) },
    { status: response.status, headers: response.headers },
  );
}
