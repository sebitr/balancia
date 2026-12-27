import { beforeEach, describe, expect, it, vi } from "vitest";
import { authorizeGroup } from "@/lib/security/authorization";
import { actorOf, type Principal } from "@/modules/agent-access/principal";
import { expenseInputSchema } from "@/modules/expenses/schemas";
import {
  createExpense,
  deleteExpense,
  restoreExpense,
} from "@/modules/expenses/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";
import { joinGroup, mobileCaller, type Asker } from "../helpers/mobile";

/**
 * The history narrowed to AI assistants, over the mobile API. What counts as
 * an assistant's change is `assistant-changes-in-activity.test.ts`'s; here is
 * what the route answers, and that a line says for itself how its entry stands
 * now: what happened to it since may be a person's doing, and then it is not
 * on the narrowed page to be read there.
 */

const asker = vi.hoisted(() => ({ value: null as Asker }));

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () =>
    asker.value?.kind === "user" ? asker.value : null,
  getCurrentActor: async () => asker.value,
  getClientIp: async () => "127.0.0.1",
}));

const route = await import("@/app/api/groups/[groupId]/activity/route");
const call = mobileCaller(asker);

async function flat() {
  const ada = await createTestUser({ name: "Ada" });
  const group = await createTestGroup(ada, { name: "Flat" });
  const assistant = await authorizeGroup(
    actorOf({
      kind: "grant",
      credentialId: "grant-1",
      userId: ada.userId,
      email: ada.email,
      name: ada.name,
      scope: "write",
      groupId: null,
      label: "An assistant",
      expiresAt: null,
    } as unknown as Principal),
    group.groupId,
  );
  const expense = (description: string) =>
    expenseInputSchema.parse({
      description,
      amount: "3000",
      currency: "EUR",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
      splitMethod: "equal",
      splitEntries: [{ participantId: group.ownerParticipantId }],
    });
  return {
    ada,
    group,
    assistant,
    expense,
    read: async (as: Asker, query = "") => {
      const answer = await call(route.GET, "GET", as, {
        params: { groupId: group.groupId },
        query,
      });
      expect(answer.status).toBe(200);
      return answer.body as {
        hasAssistant: boolean;
        activity: {
          action: string;
          metadata: { description?: string } | null;
          viaAssistant: boolean;
          restorable: boolean;
          openable: boolean;
        }[];
      };
    },
  };
}

let f: Awaited<ReturnType<typeof flat>>;
beforeEach(async () => {
  f = await flat();
});

const told = (body: Awaited<ReturnType<typeof f.read>>) =>
  body.activity.map((line) => `${line.action} ${line.metadata?.description}`);

describe("the activity route narrowed to assistants", () => {
  it("counts only what an assistant did towards the limit", async () => {
    await createExpense(f.assistant, f.expense("Dinner"));
    await createExpense(f.group.access, f.expense("Lunch"));
    await createExpense(f.group.access, f.expense("Taxi"));

    const narrowed = await f.read(f.ada, "?via=assistant&limit=2");
    expect(told(narrowed)).toEqual(["expense.created Dinner"]);
    expect(narrowed.activity[0]!.viaAssistant).toBe(true);
  });

  it("answers with everything when it is not asked, or asked for what it does not know", async () => {
    await createExpense(f.assistant, f.expense("Dinner"));
    await createExpense(f.group.access, f.expense("Lunch"));

    for (const query of ["", "?via=", "?via=somebody"]) {
      expect(told(await f.read(f.ada, query))).toEqual([
        "expense.created Lunch",
        "expense.created Dinner",
      ]);
    }
  });

  it("says whether there is anything to narrow to, off the page or on it", async () => {
    await createExpense(f.group.access, f.expense("Lunch"));
    expect((await f.read(f.ada)).hasAssistant).toBe(false);
    expect(await f.read(f.ada, "?via=assistant")).toEqual({
      activity: [],
      hasAssistant: false,
    });

    await createExpense(f.assistant, f.expense("Dinner"));
    await createExpense(f.group.access, f.expense("Taxi"));
    const page = await f.read(f.ada, "?limit=1");
    expect(told(page)).toEqual(["expense.created Taxi"]);
    expect(page.hasAssistant).toBe(true);
  });

  it("says how an entry stands now, whoever changed it since", async () => {
    const back = await createExpense(f.assistant, f.expense("Put back"));
    await deleteExpense(f.assistant, back);
    await restoreExpense(f.group.access, back);
    const gone = await createExpense(f.assistant, f.expense("Still gone"));
    await deleteExpense(f.assistant, gone);
    const later = await createExpense(f.assistant, f.expense("Gone later"));
    await deleteExpense(f.group.access, later);

    const narrowed = await f.read(f.ada, "?via=assistant");
    expect(
      narrowed.activity.map((line) => [
        line.action,
        line.metadata?.description,
        line.restorable,
        line.openable,
      ]),
    ).toEqual([
      ["expense.created", "Gone later", false, false],
      ["expense.deleted", "Still gone", true, false],
      ["expense.created", "Still gone", false, false],
      ["expense.deleted", "Put back", false, true],
      ["expense.created", "Put back", false, true],
    ]);
  });

  it("offers a restore only to somebody who may make it", async () => {
    const id = await createExpense(f.assistant, f.expense("Dinner"));
    await deleteExpense(f.assistant, id);
    const { permissions } = f.group.access;
    expect(permissions.editAnyExpense).toBe(true);

    const ben = await createTestUser({ name: "Ben" });
    const seat = await joinGroup(f.group.groupId, ben);
    const [deletion] = (await f.read(ben, "?via=assistant")).activity;
    expect(deletion!.restorable).toBe(seat.permissions.editAnyExpense);
  });
});
