import { describe, expect, it } from "vitest";
import {
  freshIdsInOrder,
  MAX_COPY_NAME,
  planCopy,
  type CopyPlan,
} from "./plan";
import { parseSnapshot, type Snapshot } from "./schema";
import { ID, wholeExport, type WholeExport } from "./test-fixtures";

/**
 * The copy, worked out before anything is written: every row's new id, every
 * reference rewritten through the same map, and what an older file leaves out
 * filled in the way the comment at the top of `plan.ts` says.
 */

const NOW = new Date("2026-12-14T12:00:00.000Z");

function snapshotOf(data: unknown = wholeExport()): Snapshot {
  const parsed = parseSnapshot(data);
  if (!parsed.ok) throw new Error(`fixture refused: ${JSON.stringify(parsed)}`);
  return parsed.snapshot;
}

/** Ids that read in the order they were drawn, so a test can predict them. */
function counter(): () => string {
  let next = 0xf000;
  return () => {
    next -= 1; // Drawn falling, to prove the plan sorts them itself.
    return `aaaaaaaa-0000-4000-8000-${next.toString(16).padStart(12, "0")}`;
  };
}

function plan(
  data: unknown = wholeExport(),
  options: { restorer?: string; name?: string } = {},
): CopyPlan {
  const result = planCopy(snapshotOf(data), {
    restorerParticipantId: options.restorer ?? ID.ada,
    name: options.name,
    now: NOW,
    newId: counter(),
  });
  if (!result.ok) throw new Error(result.code);
  return result.plan;
}

function sourceIdsIn(value: unknown): string[] {
  const text = JSON.stringify(value, (_key, inner: unknown) =>
    typeof inner === "bigint" ? inner.toString() : inner,
  );
  return Object.values(ID).filter((id) => text.includes(id));
}

describe("freshIdsInOrder", () => {
  it("hands out ids that sort along the list, rising or falling", () => {
    const source = ["c", "a", "b"];
    const rising = freshIdsInOrder(source, "asc", counter());
    const falling = freshIdsInOrder(source, "desc", counter());

    const along = (map: Map<string, string>) =>
      source.map((id) => map.get(id) as string);
    expect(along(rising)).toEqual([...along(rising)].sort());
    expect(along(falling)).toEqual([...along(falling)].sort().reverse());
  });

  it("never hands one id out twice", () => {
    const ids = freshIdsInOrder(
      Array.from({ length: 500 }, (_, index) => `source-${index}`),
      "asc",
    );
    expect(new Set(ids.values()).size).toBe(500);
  });
});

describe("planCopy", () => {
  it("gives every row a new id and keeps none of the original's", () => {
    const copy = plan();

    expect(copy.group.id).not.toBe(ID.group);
    // The source is named for the activity line, and as nothing else.
    const { source, ...rest } = copy;
    expect(source).toEqual({ id: ID.group, name: "Lisbon" });
    // `sourceId` fields say where a row came from; everything else is new.
    const withoutSources = JSON.parse(
      JSON.stringify(rest, (key, inner: unknown) =>
        key === "sourceId" || key === "receiptSourceIds"
          ? undefined
          : typeof inner === "bigint"
            ? inner.toString()
            : inner,
      ),
    );
    expect(sourceIdsIn(withoutSources)).toEqual([]);
  });

  it("rewrites every reference through the same map", () => {
    const copy = plan();
    const person = new Map(
      copy.participants.map((entry) => [entry.sourceId, entry.id]),
    );
    const [hotel, rent] = copy.expenses;
    const [series] = copy.recurring;

    expect(hotel?.payers.map((payer) => payer.participantId)).toEqual([
      person.get(ID.ada),
      person.get(ID.ben),
    ]);
    expect(
      hotel?.splitInput?.entries.map((entry) => entry.participantId),
    ).toEqual([person.get(ID.ada), person.get(ID.ben)]);
    expect(hotel?.createdByParticipantId).toBe(person.get(ID.ada));
    expect(rent?.recurringExpenseId).toBe(series?.id);
    expect(series?.occurrences).toEqual([
      { occurrenceDate: "2026-11-05", expenseId: rent?.id },
    ]);
    expect(series?.payers).toEqual([
      { participantId: person.get(ID.ada), amount: "90000" },
    ]);
    expect(copy.settlements[0]).toMatchObject({
      fromParticipantId: person.get(ID.ben),
      toParticipantId: person.get(ID.ada),
      createdByParticipantId: person.get(ID.ben),
    });
    expect(copy.group.defaultSplit).toEqual({
      method: "shares",
      includedIds: [person.get(ID.ada), person.get(ID.ben)],
      values: {
        [person.get(ID.ada) as string]: "2",
        [person.get(ID.ben) as string]: "1",
      },
    });
  });

  it("keeps the order the lists break ties in", () => {
    const copy = plan();

    // Places: as the balance service reads them, rising.
    const places = copy.participants.map((entry) => entry.id);
    expect(places).toEqual([...places].sort());
    // Ada and Ben joined in the same millisecond; their ids still say who
    // came first.
    expect(copy.participants[0]?.createdAt).toEqual(
      copy.participants[1]?.createdAt,
    );
    expect(copy.participants.map((entry) => entry.sourceId)).toEqual([
      ID.ada,
      ID.ben,
      ID.cleo,
    ]);

    // Entries and repayments: as the list shows them, falling.
    const entries = copy.expenses.map((entry) => entry.id);
    expect(entries).toEqual([...entries].sort().reverse());
  });

  it("brings every amount back exactly, converted parts included", () => {
    const [hotel] = plan().expenses;

    expect(hotel).toMatchObject({
      amount: 30001n,
      currency: "GBP",
      convertedAmount: 35001n,
      convertedCurrency: "EUR",
      exchangeRate: "1.166661111",
      exchangeRateSource: "manual",
    });
    expect(hotel?.payers.map((payer) => payer.convertedAmount)).toEqual([
      23334n,
      11667n,
    ]);
    expect(hotel?.shares.map((share) => share.convertedAmount)).toEqual([
      17501n,
      17500n,
    ]);
  });

  it("keeps income as income, and who left as having left", () => {
    const copy = plan();

    expect(copy.expenses[2]?.direction).toBe("in");
    expect(
      copy.participants.find((entry) => entry.sourceId === ID.cleo)?.removedAt,
    ).toEqual(new Date("2026-11-20T10:00:00.000Z"));
  });

  it("links only the chosen place", () => {
    const copy = plan(wholeExport(), { restorer: ID.ben });

    expect(copy.restorer.sourceId).toBe(ID.ben);
    expect(
      copy.participants
        .filter((entry) => entry.isRestorer)
        .map((e) => e.sourceId),
    ).toEqual([ID.ben]);
  });

  it("notes which series were running, for the copy to pause", () => {
    expect(plan().recurring.map((entry) => entry.wasRunning)).toEqual([true]);
  });

  it("lists the receipts named on each entry, by their original id", () => {
    const copy = plan();
    expect(copy.expenses[0]?.receiptSourceIds).toEqual([ID.receipt]);
    expect(copy.receiptsUnlisted).toBe(0);
  });

  describe("names", () => {
    it("takes the name given, trimmed", () => {
      expect(plan(wholeExport(), { name: "  Lisbon again " }).group.name).toBe(
        "Lisbon again",
      );
    });

    it("falls back on the original's name", () => {
      expect(plan(wholeExport(), { name: "   " }).group.name).toBe("Lisbon");
    });

    it("refuses a name longer than a group's may be", () => {
      expect(
        planCopy(snapshotOf(), {
          restorerParticipantId: ID.ada,
          name: "x".repeat(MAX_COPY_NAME + 1),
          now: NOW,
        }),
      ).toEqual({ ok: false, code: "invalid-name" });
    });
  });

  describe("the restorer's place", () => {
    it("is refused when the file does not have it", () => {
      expect(
        planCopy(snapshotOf(), {
          restorerParticipantId: "29999999-0000-4000-8000-000000000000",
          now: NOW,
        }),
      ).toEqual({ ok: false, code: "unknown-place" });
    });

    it("is refused when that person had left the group", () => {
      expect(
        planCopy(snapshotOf(), { restorerParticipantId: ID.cleo, now: NOW }),
      ).toEqual({ ok: false, code: "unknown-place" });
    });
  });

  describe("a file written before the restore fields", () => {
    function older(): WholeExport {
      const data = wholeExport();
      for (const person of data.participants) {
        delete (person as Partial<typeof person>).createdAt;
        delete (person as Partial<typeof person>).removedAt;
      }
      for (const entry of data.expenses) {
        const loose = entry as Partial<typeof entry>;
        delete loose.splitInput;
        delete loose.attachments;
        delete loose.exchangeRateSource;
        for (const part of [...entry.payers, ...entry.shares]) {
          delete (part as { convertedAmount?: string }).convertedAmount;
        }
      }
      const series = data.recurringExpenses[0] as Partial<
        WholeExport["recurringExpenses"][number]
      >;
      delete series.payers;
      delete series.splitMethod;
      delete series.splitEntries;
      return data;
    }

    it("derives converted parts that still add up to the stored total", () => {
      const [hotel] = plan(older()).expenses;
      const total = (parts: readonly { convertedAmount: bigint | null }[]) =>
        parts.reduce((sum, part) => sum + (part.convertedAmount ?? 0n), 0n);

      expect(hotel?.convertedAmount).toBe(35001n);
      expect(total(hotel?.payers ?? [])).toBe(35001n);
      expect(total(hotel?.shares ?? [])).toBe(35001n);
      expect(hotel?.exchangeRateSource).toBe("import");
      expect(hotel?.splitInput).toBeNull();
    });

    it("brings everybody back, in the file's order", () => {
      const copy = plan(older());
      expect(copy.participants.every((entry) => entry.removedAt === null)).toBe(
        true,
      );
      const joined = copy.participants.map((entry) =>
        entry.createdAt.getTime(),
      );
      expect(joined).toEqual([...joined].sort((a, b) => a - b));
    });

    it("leaves out a series it cannot describe, and the entry's link to it", () => {
      const copy = plan(older());
      expect(copy.recurring).toEqual([]);
      expect(copy.recurringSkipped).toBe(1);
      expect(copy.expenses[1]?.recurringExpenseId).toBeNull();
    });

    it("counts the receipts it only knows the number of", () => {
      const copy = plan(older());
      expect(copy.receiptsUnlisted).toBe(1);
      expect(copy.expenses[0]?.receiptSourceIds).toEqual([]);
    });
  });

  it("drops a default split that would name fewer than two people", () => {
    const data = wholeExport();
    data.group.defaultSplit.includedIds = [ID.ada];
    expect(plan(data).group.defaultSplit).toBeNull();
  });
});
