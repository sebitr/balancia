import { authorizeGroup } from "@/lib/security/authorization";
import {
  findOpenableEntries,
  findRestorableDeletions,
  hasAssistantActivity,
  listGroupActivity,
} from "@/modules/activity/service";
import { undoableMerges } from "@/modules/merge/undoable";
import {
  apiActor,
  isUuid,
  mobileApiError,
  noStore,
  serializeActivity,
} from "@/app/api/mobile";
import { knowsAdjustments } from "@/modules/expenses/split-compat";
import { trackRoute } from "@/lib/metrics/http";

/**
 * The group's append-only history, newest first: all of it, or with
 * `?via=assistant` only what AI assistants did, as the web's screen has it.
 */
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
  // Anything unknown is the whole history, as in the screen's own address.
  const viaAssistant = url.searchParams.get("via") === "assistant";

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
    const [activity, hasAssistant] = await Promise.all([
      listGroupActivity(access.groupId, {
        limit,
        raw: true,
        ...(viaAssistant ? { viaAssistant: true as const } : {}),
      }),
      hasAssistantActivity(access.groupId),
    ]);
    const [mergeUndo, restorable, openable] = await Promise.all([
      undoableMerges(access.actor, activity),
      findRestorableDeletions(access, activity),
      findOpenableEntries(access.groupId, activity),
    ]);
    return noStore({
      // Whether narrowing would find anything, however far back.
      hasAssistant,
      activity: activity.map((entry) => ({
        ...serializeActivity(entry, knowsAdjustments(request)),
        // On the line of a merge this reader agreed to, whose id is the
        // line's `entityId`: until when they can undo it. Null on every other.
        undoableUntil: mergeUndo.get(entry.id)?.until ?? null,
        // How the entry stands now. A client can read that off a whole page,
        // from what happened next; on a narrowed one, what happened next may
        // be a person's doing and so not there.
        restorable: restorable.has(entry.id),
        openable: entry.entityId !== null && openable.has(entry.entityId),
      })),
    });
  } catch (error) {
    return mobileApiError(error, "/api/groups/[groupId]/activity GET", {
      groupId,
    });
  }
}
