import { readFileSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { describe, expect, it, vi } from "vitest";
import { getDb } from "@/lib/db/client";
import { expenses, settlements } from "@/lib/db/schema";
import { telemetry } from "@/lib/telemetry";
import { balancesSumToZero } from "@/modules/balances/engine";
import { loadGroupBalances } from "@/modules/balances/service";
import { listParticipants } from "@/modules/groups/service";
import {
  CREATE_PARTICIPANT,
  commitImportRun,
  saveParticipantMapping,
  stageImport,
  type ImportPreview,
} from "@/modules/imports/service";
import { createTestGroup, createTestUser } from "../helpers/factories";

/**
 * A Spliit group brought across: preview, who is who, commit, and again.
 */

const FIXTURE = readFileSync(
  path.join(process.cwd(), "tests/fixtures/spliit/export.json"),
);

type Group = Awaited<ReturnType<typeof createTestGroup>>;

const stage = (group: Group, bytes: Buffer = FIXTURE) =>
  stageImport(group.access, { name: "Spliit Export - 2026-07-04.json", bytes });

async function commit(group: Group, preview: ImportPreview) {
  await saveParticipantMapping(
    group.access,
    preview.importRunId,
    Object.fromEntries(
      preview.sourceParticipants.map((name) => [
        name,
        preview.suggestedMapping[name] ?? CREATE_PARTICIPANT,
      ]),
    ),
  );
  return commitImportRun(preview.importRunId, group.groupId);
}

/** Balances by name, in minor units, of the group's one currency. */
async function balancesByName(group: Group, currency: string) {
  const balances = await loadGroupBalances(group.access);
  expect(balances.currencies.map((entry) => entry.currency)).toEqual([
    currency,
  ]);
  const [of] = balances.currencies;
  expect(balancesSumToZero(of.balances)).toBe(true);
  const people = await listParticipants(group.groupId);
  const nameOf = new Map(people.map((p) => [p.id, p.displayName]));
  return Object.fromEntries(
    of.balances.map((entry) => [nameOf.get(entry.participantId), entry.amount]),
  );
}

describe("importing a Spliit group", () => {
  it("previews without writing, then lands on Spliit's balances", async () => {
    const group = await createTestGroup(await createTestUser({ name: "Ada" }));
    const preview = await stage(group);

    expect(preview.format).toBe("spliit_json");
    expect(preview.expenseCount).toBe(2);
    expect(preview.settlementCount).toBe(1);
    expect(preview.sourceParticipants).toEqual(["Ada", "Blaise", "Grace"]);
    expect(preview.suggestedMapping).toEqual({
      Ada: group.ownerParticipantId,
    });
    expect(preview.you?.id).toBe(group.ownerParticipantId);
    const db = getDb();
    expect(
      await db
        .select()
        .from(expenses)
        .where(eq(expenses.groupId, group.groupId)),
    ).toEqual([]);

    const report = await commit(group, preview);
    expect(report).toMatchObject({
      imported: 3,
      failed: 0,
      participantsCreated: 2,
    });

    // Dinner 100.00 paid by Ada, its odd cent on Grace; tram passes 27.60
    // paid by Blaise (12.00 his, 15.60 Grace's); Grace paid Ada back 30.00.
    expect(await balancesByName(group, "EUR")).toEqual({
      Ada: 3667n,
      Blaise: -1773n,
      Grace: -1894n,
    });

    const [payment] = await db
      .select()
      .from(settlements)
      .where(eq(settlements.groupId, group.groupId));
    expect(payment.amount).toBe(3000n);
  });

  it("creates no duplicates when the same file is imported again", async () => {
    const group = await createTestGroup(await createTestUser());
    await commit(group, await stage(group));

    const again = await stage(group);
    expect(again.duplicateCount).toBe(3);
    expect(await commit(group, again)).toMatchObject({
      imported: 0,
      skipped: 3,
      participantsCreated: 0,
    });
  });

  it.each([
    // The odd unit is Grace's in both, as in Spliit.
    ["JPY", 1000, { Ada: 667n, Blaise: -333n, Grace: -334n }],
    ["KWD", 10000, { Ada: 6667n, Blaise: -3333n, Grace: -3334n }],
  ])("keeps %s to the unit", async (currencyCode, amount, expected) => {
    const source = JSON.parse(FIXTURE.toString("utf8"));
    const group = await createTestGroup(await createTestUser({ name: "Ada" }), {
      currencyMode: "separate",
    });
    const preview = await stage(
      group,
      Buffer.from(
        JSON.stringify({
          ...source,
          currencyCode,
          expenses: [{ ...source.expenses[0], amount }],
        }),
      ),
    );
    expect(await commit(group, preview)).toMatchObject({
      imported: 1,
      failed: 0,
    });
    expect(await balancesByName(group, currencyCode)).toEqual(expected);
  });

  it("is not counted as a Splitwise import", async () => {
    const started = vi.spyOn(telemetry, "splitwiseImportStarted");
    const completed = vi.spyOn(telemetry, "splitwiseImportCompleted");
    const group = await createTestGroup(await createTestUser());
    await commit(group, await stage(group));
    expect(started).not.toHaveBeenCalled();
    expect(completed).not.toHaveBeenCalled();
  });
});
