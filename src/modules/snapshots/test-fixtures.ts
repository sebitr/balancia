import type { SnapshotInput } from "./schema";

/**
 * A small, whole export to restore — written by hand, in the shape Export
 * writes, so the schema and plan tests start from something valid and break
 * one thing at a time.
 */

export const ID = {
  group: "10000000-0000-4000-8000-000000000000",
  ada: "20000000-0000-4000-8000-00000000000a",
  ben: "20000000-0000-4000-8000-00000000000b",
  cleo: "20000000-0000-4000-8000-00000000000c",
  dinner: "30000000-0000-4000-8000-000000000001",
  hotel: "30000000-0000-4000-8000-000000000002",
  rent: "30000000-0000-4000-8000-000000000003",
  payback: "40000000-0000-4000-8000-000000000001",
  rentSeries: "50000000-0000-4000-8000-000000000001",
  receipt: "60000000-0000-4000-8000-000000000001",
} as const;

export function wholeExport(): WholeExport {
  return {
    balancia: { exportVersion: 1, exportedAt: "2026-12-01T09:00:00.000Z" },
    group: {
      id: ID.group,
      name: "Lisbon",
      currencyMode: "converted",
      baseCurrency: "EUR",
      timezone: "Europe/Lisbon",
      archivedAt: null,
      description: "Spring trip",
      icon: "plane",
      iconColor: "sky",
      defaultSplit: {
        method: "shares",
        includedIds: [ID.ada, ID.ben],
        values: { [ID.ada]: "2", [ID.ben]: "1" },
      },
    },
    participants: [
      {
        id: ID.ada,
        displayName: "Ada",
        email: "ada@example.test",
        role: "owner",
        hasAccount: true,
        removedAt: null,
        createdAt: "2026-11-01T10:00:00.000Z",
      },
      {
        id: ID.ben,
        displayName: "Ben",
        email: null,
        role: "member",
        hasAccount: true,
        removedAt: null,
        createdAt: "2026-11-01T10:00:00.000Z",
      },
      {
        id: ID.cleo,
        displayName: "Cléo",
        email: null,
        role: "guest",
        hasAccount: false,
        removedAt: "2026-11-20T10:00:00.000Z",
        createdAt: "2026-11-02T10:00:00.000Z",
      },
    ],
    // As the list shows them: newest day first.
    expenses: [
      {
        id: ID.hotel,
        direction: "out",
        description: "Hotel",
        notes: null,
        category: "accommodation",
        subcategory: null,
        amount: "30001",
        currency: "GBP",
        convertedAmount: "35001",
        convertedCurrency: "EUR",
        exchangeRate: "1.166661111",
        exchangeRateSource: "manual",
        exchangeRateAt: "2026-11-10T10:00:00.000Z",
        splitMethod: "exact",
        splitInput: {
          method: "exact",
          entries: [
            { participantId: ID.ada, value: "15001" },
            { participantId: ID.ben, value: "15000" },
          ],
        },
        expenseDate: "2026-11-10",
        createdAt: "2026-11-10T10:00:00.000Z",
        createdByParticipantId: ID.ada,
        createdByActorType: "user",
        recurringExpenseId: null,
        attachmentCount: 1,
        attachments: [
          {
            id: ID.receipt,
            fileName: "hotel.pdf",
            contentType: "application/pdf",
            byteSize: "2048",
          },
        ],
        payers: [
          {
            participantId: ID.ada,
            amount: "20000",
            convertedAmount: "23334",
          },
          {
            participantId: ID.ben,
            amount: "10001",
            convertedAmount: "11667",
          },
        ],
        shares: [
          {
            participantId: ID.ada,
            amount: "15001",
            convertedAmount: "17501",
          },
          {
            participantId: ID.ben,
            amount: "15000",
            convertedAmount: "17500",
          },
        ],
      },
      {
        id: ID.rent,
        direction: "out",
        description: "Rent",
        notes: null,
        category: null,
        subcategory: null,
        amount: "90000",
        currency: "EUR",
        convertedAmount: null,
        convertedCurrency: null,
        exchangeRate: null,
        splitMethod: "equal",
        expenseDate: "2026-11-05",
        createdAt: "2026-11-05T06:00:00.000Z",
        recurringExpenseId: ID.rentSeries,
        createdByActorType: "system",
        createdByParticipantId: null,
        attachments: [],
        payers: [{ participantId: ID.ada, amount: "90000" }],
        shares: [
          { participantId: ID.ada, amount: "30000" },
          { participantId: ID.ben, amount: "30000" },
          { participantId: ID.cleo, amount: "30000" },
        ],
      },
      {
        id: ID.dinner,
        direction: "in",
        description: "Refund",
        notes: "Deposit back",
        category: null,
        subcategory: null,
        amount: "1000",
        currency: "EUR",
        convertedAmount: null,
        convertedCurrency: null,
        exchangeRate: null,
        splitMethod: "shares",
        expenseDate: "2026-11-03",
        createdAt: "2026-11-03T10:00:00.000Z",
        recurringExpenseId: null,
        attachments: [],
        payers: [{ participantId: ID.cleo, amount: "1000" }],
        shares: [
          { participantId: ID.ada, amount: "667" },
          { participantId: ID.cleo, amount: "333" },
        ],
      },
    ],
    settlements: [
      {
        id: ID.payback,
        fromParticipantId: ID.ben,
        toParticipantId: ID.ada,
        amount: "5000",
        currency: "EUR",
        convertedAmount: null,
        convertedCurrency: null,
        exchangeRate: null,
        settledOn: "2026-11-15",
        notes: null,
        paymentMethod: "bank transfer",
        createdAt: "2026-11-15T10:00:00.000Z",
        createdByActorType: "user",
        createdByParticipantId: ID.ben,
      },
    ],
    recurringExpenses: [
      {
        id: ID.rentSeries,
        direction: "out",
        description: "Rent",
        notes: null,
        category: null,
        subcategory: null,
        amount: "90000",
        currency: "EUR",
        exchangeRate: null,
        exchangeRateSource: null,
        frequency: "monthly",
        interval: 1,
        weekday: null,
        weekOfMonth: null,
        dayOfMonth: 5,
        monthOfYear: null,
        startDate: "2026-11-05",
        endDate: null,
        occurrenceCount: null,
        paused: false,
        timezone: "Europe/Lisbon",
        generatedCount: 1,
        payers: [{ participantId: ID.ada, amount: "90000" }],
        splitMethod: "equal",
        splitEntries: [
          { participantId: ID.ada },
          { participantId: ID.ben },
          { participantId: ID.cleo },
        ],
        nextRunAt: "2026-12-05T06:00:00.000Z",
        lastRunAt: "2026-11-05T06:00:00.000Z",
        createdAt: "2026-11-04T10:00:00.000Z",
        createdByActorType: "user",
        createdByParticipantId: ID.ada,
        occurrences: [{ occurrenceDate: "2026-11-05", expenseId: ID.rent }],
      },
    ],
  };
}

/** Every list and optional field present, so a test can break any of them. */
export type WholeExport = SnapshotInput & {
  group: SnapshotInput["group"] & {
    defaultSplit: NonNullable<SnapshotInput["group"]["defaultSplit"]>;
  };
  expenses: (SnapshotInput["expenses"][number] & {
    attachments: NonNullable<
      SnapshotInput["expenses"][number]["attachments"]
    >;
  })[];
  recurringExpenses: (NonNullable<
    SnapshotInput["recurringExpenses"]
  >[number] & {
    payers: NonNullable<
      NonNullable<SnapshotInput["recurringExpenses"]>[number]["payers"]
    >;
    splitEntries: NonNullable<
      NonNullable<SnapshotInput["recurringExpenses"]>[number]["splitEntries"]
    >;
  })[];
};
