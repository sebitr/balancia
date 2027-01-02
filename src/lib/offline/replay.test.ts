import { describe, expect, it } from "vitest";
import { backoffMs, classifyAnswer, isDue } from "./replay";

/**
 * What happens to somebody's expense when the server answers.
 *
 * Every case here is a real evening: four expenses typed at dinner in a place
 * with no signal, and the phone finding a network again at some point that
 * night. The queue has exactly two ways to be wrong — losing an entry, or
 * writing it twice — and the classification below is where the first one would
 * happen. So the tests are written as "does this drop the entry", not as a
 * table of status codes.
 */

/** What the route answers a write with. */
const WRITTEN = { expenseId: "e1" };

describe("classifyAnswer", () => {
  it("treats a created expense as written", () => {
    // Also what a replay gets: the route answers 201 with the id it made the
    // first time. The queue cannot tell the two apart and does not need to —
    // both mean the server has the entry exactly once.
    expect(classifyAnswer(201, WRITTEN)).toEqual({ kind: "written" });
  });

  it("treats a plain 200 as written too", () => {
    // Not what this server sends today. Accepted because "already done" is
    // conventionally 200, and the queue must not be the reason an entry is
    // sent a third time if something in front of the route ever answers that.
    expect(classifyAnswer(200, WRITTEN)).toEqual({ kind: "written" });
  });

  it("does not take a 200 for the server's word without the entry's id", () => {
    // Anything between the phone and Balancia can answer 200. Only the route
    // names the expense it wrote.
    for (const body of [undefined, null, "<html>", {}, { ok: true }]) {
      expect(classifyAnswer(200, body)).toEqual({ kind: "retry" });
      expect(classifyAnswer(201, body)).toEqual({ kind: "retry" });
    }
    expect(classifyAnswer(201, { expenseId: 7 })).toEqual({ kind: "retry" });
    expect(classifyAnswer(201, { expenseId: "" })).toEqual({ kind: "retry" });
  });

  it("keeps the entry when the session has expired", () => {
    // The case that would hurt most. A phone that has been offline for hours
    // very often has a session that timed out, so 401 is the *likeliest*
    // greeting a reconnecting flush gets — and treating it as a refusal would
    // throw away the evening at the moment the reader signs back in.
    expect(classifyAnswer(401)).toEqual({ kind: "retry" });
  });

  it("keeps the entry when the server is rate limiting", () => {
    expect(classifyAnswer(429)).toEqual({ kind: "retry" });
  });

  it("keeps the entry when the server is broken", () => {
    expect(classifyAnswer(500)).toEqual({ kind: "retry" });
    expect(classifyAnswer(502)).toEqual({ kind: "retry" });
  });

  it("keeps the entry on a status it has never heard of", () => {
    // A proxy, a captive portal, a future version of the API. None of them are
    // evidence about the expense, so none of them may discard it.
    expect(classifyAnswer(418)).toEqual({ kind: "retry" });
    expect(classifyAnswer(0)).toEqual({ kind: "retry" });
  });

  it("blocks when the group is gone or no longer readable", () => {
    // The mobile API answers "not found" to "no such group" and "not in it"
    // alike, on purpose, so the queue cannot tell them apart and need not.
    expect(classifyAnswer(404)).toEqual({
      kind: "blocked",
      reason: "noAccess",
    });
    expect(classifyAnswer(403)).toEqual({
      kind: "blocked",
      reason: "noAccess",
    });
  });

  it("blocks when the server understood the entry and refused it", () => {
    expect(classifyAnswer(422)).toEqual({ kind: "blocked", reason: "refused" });
  });

  it("says somebody on the entry was removed, not that the group is lost", () => {
    // Somebody removed from the group while this phone was offline, named as
    // a payer or in the split. The server used to answer that with the same
    // 404 as a vanished group, and the entry's author was told they had lost
    // a group they were still in.
    expect(classifyAnswer(422, { code: "participantNotInGroup" })).toEqual({
      kind: "blocked",
      reason: "refused",
    });
  });

  it("tells a group archived meanwhile apart from one that is gone", () => {
    // The reader can still open an archived group, so "no longer available
    // to you" would send them looking for something that is right there.
    expect(classifyAnswer(409, { code: "groupArchived" })).toEqual({
      kind: "blocked",
      reason: "archived",
    });
  });

  it("holds back any other 409 as a refusal, never as a retry", () => {
    // The group's state refused the entry and will refuse it again. Retrying
    // would also stall every entry queued behind it, since a flush stops at
    // the first one it could not send.
    expect(classifyAnswer(409)).toEqual({ kind: "blocked", reason: "refused" });
    expect(classifyAnswer(409, { code: "somethingElse" })).toEqual({
      kind: "blocked",
      reason: "refused",
    });
  });

  it("never answers anything but written, retry or blocked", () => {
    // A fourth verdict added without a home in `flushOutbox` would silently
    // fall through its `if` chain and leave the entry queued forever without
    // ever being retried.
    for (let status = 0; status <= 599; status += 1) {
      expect(["written", "retry", "blocked"]).toContain(
        classifyAnswer(status).kind,
      );
    }
  });
});

describe("classifyAnswer, for a queued edit", () => {
  it("takes the new version as proof it was written", () => {
    expect(classifyAnswer(200, { ok: true, version: "v2" }, "edit")).toEqual({
      kind: "written",
    });
  });

  it("does not take a 200 without one", () => {
    for (const body of [undefined, { ok: true }, { expenseId: "e1" }]) {
      expect(classifyAnswer(200, body, "edit")).toEqual({ kind: "retry" });
    }
  });

  it("holds back an edit somebody else got in ahead of", () => {
    expect(classifyAnswer(409, { code: "editConflict" }, "edit")).toEqual({
      kind: "blocked",
      reason: "conflict",
    });
  });

  it("says the entry is gone, not that the group is", () => {
    expect(classifyAnswer(404, { code: "entryGone" }, "edit")).toEqual({
      kind: "blocked",
      reason: "gone",
    });
    expect(classifyAnswer(404, { error: "Not found." }, "edit")).toEqual({
      kind: "blocked",
      reason: "noAccess",
    });
  });

  it("keeps it through a lapsed session", () => {
    expect(classifyAnswer(401, undefined, "edit")).toEqual({ kind: "retry" });
  });
});

describe("classifyAnswer, for a queued repayment", () => {
  it("takes the repayment's id as proof it was written", () => {
    expect(classifyAnswer(201, { settlementId: "s1" }, "repayment")).toEqual({
      kind: "written",
    });
    expect(classifyAnswer(201, { expenseId: "e1" }, "repayment")).toEqual({
      kind: "retry",
    });
  });

  it("holds back one that looks already recorded", () => {
    expect(
      classifyAnswer(409, { code: "possibleDuplicate" }, "repayment"),
    ).toEqual({ kind: "blocked", reason: "duplicate" });
  });
});

describe("backoffMs", () => {
  it("does not wait before the first attempt", () => {
    expect(backoffMs(0)).toBe(0);
  });

  it("backs off geometrically", () => {
    expect(backoffMs(1)).toBe(5_000);
    expect(backoffMs(2)).toBe(15_000);
    expect(backoffMs(3)).toBe(45_000);
  });

  it("stops at two minutes however long it has been failing", () => {
    // The ceiling matters more than the growth. What is waiting is a person's
    // expenses, and the visible cost of a long wait is a group that goes on
    // showing the wrong total.
    expect(backoffMs(10)).toBe(120_000);
    expect(backoffMs(1000)).toBe(120_000);
  });
});

describe("isDue", () => {
  it("sends an entry that has never been tried straight away", () => {
    expect(isDue({ attempts: 0, lastAttemptAt: null }, 1_000)).toBe(true);
  });

  it("holds an entry back until its backoff has passed", () => {
    const entry = { attempts: 1, lastAttemptAt: 1_000 };
    expect(isDue(entry, 1_000 + 4_999)).toBe(false);
    expect(isDue(entry, 1_000 + 5_000)).toBe(true);
  });

  it("sends anything held over from an earlier session", () => {
    // A queue read at start-up carries timestamps from hours ago, and every
    // one of them is due. This is the ordinary case, not an edge one: it is
    // what happens when the app is opened the morning after.
    expect(isDue({ attempts: 9, lastAttemptAt: 0 }, 8 * 3_600_000)).toBe(true);
  });
});

describe("text the database cannot store", () => {
  it("holds the entry back rather than sending it for ever", () => {
    expect(classifyAnswer(400, { code: "unsavableText" })).toEqual({
      kind: "blocked",
      reason: "refused",
    });
  });

  it("is the only 400 that does", () => {
    expect(classifyAnswer(400)).toEqual({ kind: "retry" });
    expect(classifyAnswer(400, { code: "somethingElse" })).toEqual({
      kind: "retry",
    });
  });
});
