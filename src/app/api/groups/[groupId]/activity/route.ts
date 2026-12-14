import { authorizeGroup } from "@/lib/security/authorization";
import { listGroupActivity } from "@/modules/activity/service";
import {
  apiActor,
  isUuid,
  mobileApiError,
  noStore,
  serializeActivity,
} from "@/app/api/mobile";
import { trackRoute } from "@/lib/metrics/http";

/** The group's append-only history, newest first. */
export async function GET(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/activity">,
) {
  return trackRoute("/api/groups/[groupId]/activity", "GET", () =>
    handleGet(request, context),
  );
}

async function handleGet(
  request: Request,
  context: RouteContext<"/api/groups/[groupId]/activity">,
) {
  const { groupId } = await context.params;
  if (!isUuid(groupId)) {
    return noStore({ error: "Not found." }, { status: 404 });
  }

  const url = new URL(request.url);
  const limitRaw = Number(url.searchParams.get("limit") ?? "100");
  const limit =
    Number.isInteger(limitRaw) && limitRaw >= 1 && limitRaw <= 200
      ? limitRaw
      : 100;

  try {
    const actor = await apiActor(
      request,
      "/api/groups/[groupId]/activity",
      "GET",
      groupId,
    );
    const access = await authorizeGroup(actor, groupId);
    // Raw: the events as they were written. Clients word them themselves, and
    // were written against one row per event; the web feed's folded change of
    // type and filled-in repayment parties are for the screen that prints them.
    const activity = await listGroupActivity(access.groupId, {
      limit,
      raw: true,
    });
    return noStore({ activity: activity.map(serializeActivity) });
  } catch (error) {
    return mobileApiError(error, "/api/groups/[groupId]/activity GET", {
      groupId,
    });
  }
}
