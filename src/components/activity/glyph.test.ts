import { describe, expect, it } from "vitest";
import type { ActivityEntry } from "@/modules/activity/service";
import { glyphOf, isRemoval } from "./glyph";

/** Which icon a line wears: the act it was, not the id it was stored under. */

function event(
  action: string,
  metadata: Record<string, unknown> | null = null,
  overrides: Partial<ActivityEntry> = {},
): ActivityEntry {
  return {
    id: "a1",
    action: action as ActivityEntry["action"],
    entityType: "expense",
    entityId: "e1",
    metadata,
    actorLabel: "Ada",
    actorType: "user",
    actorParticipantId: "p-ada",
    createdAt: new Date("2026-09-01T10:00:00Z"),
    ...overrides,
  };
}

describe("the icon of a line", () => {
  it.each([
    ["expense.created", null, "add"],
    ["expense.created", { direction: "in" }, "add"],
    ["expense.deleted", null, "delete"],
    ["expense.restored", null, "restore"],
    ["expense.updated", null, "edit"],
    ["expense.updated", { changed: ["category"] }, "category"],
    ["expense.updated", { changed: ["receipts"] }, "receipts"],
    ["expense.updated", { changed: ["category", "date"] }, "edit"],
    ["settlement.created", null, "repayment"],
    ["settlement.updated", null, "edit"],
    ["recurring.created", null, "recurring"],
    ["recurring.generated", null, "recurring"],
    ["recurring.updated", null, "edit"],
    ["recurring.updated", { paused: true }, "pause"],
    ["recurring.updated", { paused: false }, "resume"],
    ["participant.created", null, "addPerson"],
    ["participant.removed", null, "removePerson"],
    ["participant.merged", null, "merge"],
    ["member.added", null, "addPerson"],
    ["member.added", { via: "join_link" }, "join"],
    ["guest_link.created", null, "link"],
    ["guest_link.created", { via: "join_link" }, "join"],
    ["guest_link.revoked", null, "unlink"],
    ["group.updated", null, "groupSettings"],
    ["group.archived", { archived: true }, "archive"],
    ["group.archived", { archived: false }, "unarchive"],
    ["reminder.sent", null, "reminder"],
    ["import.completed", null, "import"],
  ])("%s %j is %s", (action, metadata, glyph) => {
    expect(glyphOf(event(action, metadata))).toBe(glyph);
  });

  it("is a way out for somebody who left, not a removal", () => {
    const left = event("participant.removed", null, { entityId: "p-ada" });
    expect(glyphOf(left)).toBe("leave");
    expect(isRemoval("leave")).toBe(false);
  });

  it("is an edit for a change of type, whatever the log wrote", () => {
    const converted = event("settlement.created", null, {
      replaces: {
        action: "expense.deleted",
        entityType: "expense",
        entityId: "e1",
        metadata: null,
      },
    });
    expect(glyphOf(converted)).toBe("edit");
  });

  it("is an edit for an action a newer version wrote", () => {
    expect(glyphOf(event("expense.teleported"))).toBe("edit");
  });

  it("is red for what was taken away", () => {
    expect(isRemoval("delete")).toBe(true);
    expect(isRemoval("removePerson")).toBe(true);
    expect(isRemoval("restore")).toBe(false);
  });
});
