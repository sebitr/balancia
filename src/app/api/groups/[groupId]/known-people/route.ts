import { revalidatePath } from "next/cache";
import { z } from "zod";
import { answerInGroup } from "@/app/api/answer";
import { trackRoute } from "@/lib/metrics/http";
import {
  listKnownPeopleFor,
  pickKnownPerson,
} from "@/modules/groups/known-people";

const ROUTE = "/api/groups/[groupId]/known-people";
type Context = RouteContext<"/api/groups/[groupId]/known-people">;

/**
 * "From your groups", for this one. A reader who may add nobody gets an empty
 * list, not a refusal, so a screen can ask without knowing the rule.
 */
export async function GET(request: Request, context: Context) {
  return trackRoute(ROUTE, "GET", async () =>
    answerInGroup(
      request,
      {
        route: ROUTE,
        method: "GET",
        ids: await context.params,
        requireActive: true,
      },
      async (access) => ({ people: await listKnownPeopleFor(access) }),
    ),
  );
}

/** Picks one: a seat at once, and a request to the account behind it. */
export async function POST(request: Request, context: Context) {
  return trackRoute(ROUTE, "POST", async () => {
    const ids = await context.params;
    return answerInGroup(
      request,
      {
        route: ROUTE,
        method: "POST",
        ids,
        requireActive: true,
        schema: z.object({ handle: z.string() }),
        status: 201,
      },
      async (access, { handle }) => {
        const picked = await pickKnownPerson(access, handle);
        revalidatePath(`/groups/${ids.groupId}/members`);
        revalidatePath(`/groups/${ids.groupId}`);
        return picked;
      },
    );
  });
}
