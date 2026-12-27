import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { ActivityFeed } from "@/components/activity/activity-feed";
import {
  ActivityFilter,
  activityFilterFrom,
} from "@/components/activity/activity-filter";
import { PageHeader } from "@/components/ui/page-header";
import { LiveChanges } from "@/components/groups/live-changes";
import { requireGroupAccess } from "@/lib/actions";
import {
  findOpenableEntries,
  findRestorableDeletions,
  hasAssistantActivity,
  listGroupActivity,
  namesInActivity,
} from "@/modules/activity/service";
import { undoableUntil } from "@/modules/groups/merge";
import { readGroupMark } from "@/modules/live/mark";

/**
 * The group's full history.
 *
 * The overview shows only what is new and hands the rest here, so "what
 * changed while I was away" stays a glance rather than a scroll. It leads here
 * from that block's "View all" and from a row at its foot that is there
 * whether or not anything is new; so does the Shortcuts card in settings.
 *
 * It is also where a deleted entry, or a removed person, comes back from once
 * the Undo toast has gone. The overview's short list offers no such button: it
 * is a summary of news, and this is the page that answers "where did it go".
 *
 * `?via=assistant` narrows it to what AI assistants did. The filter is drawn
 * only in a group where one has done something, or where the address already
 * asks for it: anywhere else it is a control with nothing behind it.
 */

/** Deep enough to cover a long trip, short enough to stay one request. */
const LIMIT = 100;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("group");
  return { title: t("activityMetaTitle") };
}

export default async function GroupActivityPage({
  params,
  searchParams,
}: PageProps<"/groups/[groupId]/activity">) {
  const { groupId } = await params;
  const filter = activityFilterFrom((await searchParams).via);
  const access = await requireGroupAccess(groupId);
  // Before anything it is about to show; see `readGroupMark`.
  const mark = await readGroupMark(access, "all");
  const [entries, filterable, t, tActivity, tCommon] = await Promise.all([
    listGroupActivity(access.groupId, {
      limit: LIMIT,
      ...(filter === "assistant" ? { viaAssistant: true as const } : {}),
    }),
    filter === "assistant" || hasAssistantActivity(access.groupId),
    getTranslations("group"),
    getTranslations("activity"),
    getTranslations("common"),
  ]);
  // After the list rather than beside it: which deletions can still be taken
  // back, and whom a repayment names, are questions about exactly these rows.
  const [restorable, names, openable, mergeUndo] = await Promise.all([
    findRestorableDeletions(access, entries),
    namesInActivity(access.groupId, entries),
    findOpenableEntries(access.groupId, entries),
    undoableMerges(access.actor, entries),
  ]);

  return (
    // The width every other screen of the group has, so that its header stands
    // still between them; the lines themselves keep a readable measure.
    <div data-layout="wide" className="flex flex-col gap-4 lg:*:max-w-3xl">
      <LiveChanges
        groupId={groupId}
        mark={mark}
        path={`/groups/${groupId}/activity`}
      />
      <PageHeader
        title={t("activityTitle")}
        back={{
          href: `/groups/${groupId}`,
          label: tCommon("backToGroup"),
          // The group's tabs are above the screen from there up.
          until: "lg",
        }}
      />
      {filterable && (
        <ActivityFilter groupId={access.groupId} filter={filter} />
      )}
      <ActivityFeed
        entries={entries}
        groupId={access.groupId}
        restorable={restorable}
        openable={openable}
        timeZone={access.group.timezone}
        people={{ you: access.participantId, names }}
        mergeUndo={mergeUndo}
        emptyText={
          filter === "assistant"
            ? tActivity("filter.assistantEmpty")
            : undefined
        }
      />
    </div>
  );
}

/**
 * Which merge lines carry Undo for this reader, and until when (F5, F6): the
 * two who agreed to a merge, for its thirty days, and nobody else — Chloe
 * reads the same line without it. Keyed by the activity row.
 */
async function undoableMerges(
  actor: Awaited<ReturnType<typeof requireGroupAccess>>["actor"],
  entries: Awaited<ReturnType<typeof listGroupActivity>>,
): Promise<ReadonlyMap<string, { mergeId: string; until: string }>> {
  const found = new Map<string, { mergeId: string; until: string }>();
  if (actor.kind !== "user") return found;
  for (const entry of entries) {
    if (entry.action !== "participant.merged" || !entry.entityId) continue;
    const until = await undoableUntil(actor.userId, entry.entityId);
    if (until) {
      found.set(entry.id, {
        mergeId: entry.entityId,
        until: until.toISOString(),
      });
    }
  }
  return found;
}
