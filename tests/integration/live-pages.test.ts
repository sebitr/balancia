import { isValidElement, type ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFormatter } from "next-intl";
import { LiveChanges } from "@/components/groups/live-changes";
import { getPool } from "@/lib/db/client";
import type { GroupAccess } from "@/lib/security/authorization";
import { createExpense } from "@/modules/expenses/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
  type TestGroup,
} from "../helpers/factories";

/**
 * The seven screens that offer what somebody else changed, each held to what
 * only the screen itself can get wrong: that it has the button at all, that
 * its mark is about what it shows, and that the mark was read before any of
 * it. Read beside the data or after it, a mark counts a change the page does
 * not have as one it does, and that change is never offered.
 */

const page = vi.hoisted(() => ({
  access: null as GroupAccess | null,
  /** Connections asked for since the page started. */
  queries: 0,
  queriesBeforeMark: null as number | null,
  queriesDuringMark: null as number | null,
}));

vi.mock("@/lib/actions", () => ({
  requireGroupAccess: async () => page.access,
}));
vi.mock("@/modules/live/mark", () => ({
  readGroupMark: async (_: GroupAccess, scope: string) => {
    page.queriesBeforeMark = page.queries;
    // Long enough for anything started beside it to have asked.
    await new Promise((resolve) => setTimeout(resolve, 30));
    page.queriesDuringMark = page.queries - page.queriesBeforeMark;
    return `mark of ${scope}`;
  },
}));
// No request here to find a language, a cookie or an `after` in.
vi.mock("next-intl/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getTranslations: async () =>
    Object.assign((key: string) => key, { rich: (key: string) => key }),
  getLocale: async () => "en",
  getFormatter: async () => createFormatter({ locale: "en" }),
  getTimeZone: async () => "UTC",
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, getAll: () => [] }),
  headers: async () => new Headers(),
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  after: () => {},
}));

type Screen = readonly [
  path: string,
  scope: string,
  load: () => Promise<object>,
];
const SCREENS: readonly Screen[] = [
  ["", "all", () => import("@/app/groups/[groupId]/page")],
  ["/activity", "all", () => import("@/app/groups/[groupId]/activity/page")],
  ["/members", "all", () => import("@/app/groups/[groupId]/members/page")],
  [
    "/expenses",
    "transactions",
    () => import("@/app/groups/[groupId]/expenses/page"),
  ],
  [
    "/members/me",
    "money",
    () => import("@/app/groups/[groupId]/members/[participantId]/page"),
  ],
  ["/settle", "money", () => import("@/app/groups/[groupId]/settle/page")],
  ["/stats", "money", () => import("@/app/groups/[groupId]/stats/page")],
];

let group: TestGroup;

beforeAll(() => {
  const pool = getPool();
  const connect = pool.connect.bind(pool) as (...args: unknown[]) => unknown;
  pool.connect = ((...args: unknown[]) => {
    page.queries += 1;
    return connect(...args);
  }) as typeof pool.connect;
});

beforeEach(async () => {
  group = await createTestGroup(await createTestUser({ name: "Ada" }));
  page.access = group.access;
});

const spend = () =>
  createExpense(group.access, {
    description: "Dinner",
    notes: "",
    category: "",
    amount: "3000",
    currency: "EUR",
    exchangeRate: "",
    expenseDate: isoToday(),
    payers: [{ participantId: group.ownerParticipantId, amount: "3000" }],
    splitMethod: "equal",
    splitEntries: [{ participantId: group.ownerParticipantId }],
  });

async function draw([path, , load]: Screen) {
  const { default: Page } = (await load()) as {
    default: (props: unknown) => Promise<ReactNode>;
  };
  page.queries = 0;
  page.queriesBeforeMark = null;
  page.queriesDuringMark = null;
  return {
    path: `/groups/${group.groupId}${path.replace(/me$/, group.ownerParticipantId)}`,
    drawn: await Page({
      params: Promise.resolve({
        groupId: group.groupId,
        participantId: group.ownerParticipantId,
      }),
      searchParams: Promise.resolve({}),
    }),
  };
}

/** Every `LiveChanges` in what a page returned, and what it hangs from. */
function offers(node: ReactNode, inside: string[] = []) {
  const found: { props: unknown; inside: string[] }[] = [];
  if (Array.isArray(node)) {
    for (const child of node as ReactNode[])
      found.push(...offers(child, inside));
  } else if (
    isValidElement<{ children?: ReactNode; className?: string }>(node)
  ) {
    if (node.type === LiveChanges) found.push({ props: node.props, inside });
    else {
      const { className = "", children } = node.props;
      found.push(...offers(children, [...inside, className]));
    }
  }
  return found;
}

describe.each(SCREENS)("the screen at /groups/…%s", (...screen) => {
  it(`offers changes, counted for ${screen[1]}, from a mark read first`, async () => {
    await spend();
    const { path, drawn } = await draw(screen);

    const found = offers(drawn);
    expect(found).toHaveLength(1);
    expect(found[0]!.props).toEqual({
      groupId: group.groupId,
      mark: `mark of ${screen[1]}`,
      path,
    });
    // A size container is the containing block of what is fixed inside it, in
    // browsers with the older rule: the button would hang from it and not
    // from the window.
    expect(found[0]!.inside.join(" ")).not.toContain("@container");

    expect(page.queriesBeforeMark).toBe(0);
    expect(page.queriesDuringMark).toBe(0);
    expect(page.queries).toBeGreaterThan(0);
  });
});

describe("the transactions, empty and not", () => {
  it("keep the button in one place, so that it outlives the first entry", async () => {
    // React keeps a component by where it stands. Elsewhere on the page that
    // comes back, it would be a new one that has forgotten who pressed it.
    const place = async () => {
      const { drawn } = await draw(
        SCREENS.find(([path]) => path === "/expenses")!,
      );
      if (!isValidElement<{ children: ReactNode[] }>(drawn)) return null;
      return {
        root: drawn.type,
        at: drawn.props.children.findIndex(
          (child) => isValidElement(child) && child.type === LiveChanges,
        ),
      };
    };
    const empty = await place();
    await spend();
    const filled = await place();
    expect(empty?.at).toBe(0);
    expect(filled).toEqual(empty);
  });
});
