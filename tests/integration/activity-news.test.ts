import { describe, expect, it } from "vitest";
import { getDb } from "@/lib/db/client";
import { listGroupActivity, recordActivity } from "@/modules/activity/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";

/**
 * The overview's news is what other people did. Who "the reader" is takes two
 * ids, and either can be the only one an event carries.
 */
describe("the history without one person's own actions", () => {
  it("drops theirs before the limit and keeps everybody else's", async () => {
    const actor = await createTestUser({ name: "Ada" });
    const group = await createTestGroup(actor);
    const blaise = await addTestParticipant(group.groupId, "Blaise");
    const seat = group.ownerParticipantId;

    const write = (
      entityType: string,
      actorUserId: string | null,
      actorParticipantId: string | null,
    ) =>
      recordActivity(getDb(), {
        groupId: group.groupId,
        action: "group.updated",
        entityType,
        actorType: actorUserId || actorParticipantId ? "user" : "system",
        actorUserId,
        actorParticipantId,
      });

    await write("system", null, null);
    await write("other", null, blaise);
    // Newer than the two above, and all the reader's: with a user and a seat,
    // as a guest before the account, and as the worker writes an import.
    await write("own", actor.userId, seat);
    await write("own", null, seat);
    await write("own", actor.userId, null);

    const news = await listGroupActivity(group.groupId, {
      limit: 2,
      notBy: { actorUserId: actor.userId, actorParticipantId: seat },
    });
    expect(news.map((entry) => entry.entityType)).toEqual(["other", "system"]);

    // A guest has a seat and no account.
    const asGuest = await listGroupActivity(group.groupId, {
      limit: 100,
      notBy: { actorUserId: null, actorParticipantId: blaise },
    });
    expect(asGuest.map((entry) => entry.entityType)).not.toContain("other");
    expect(asGuest.map((entry) => entry.entityType)).toContain("system");

    // Nobody named, nothing left out.
    const all = await listGroupActivity(group.groupId, { limit: 100 });
    expect(all.filter((entry) => entry.entityType === "own")).toHaveLength(3);
  });
});
