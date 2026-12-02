import "server-only";
import { and, asc, desc, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { getDb, type Database } from "@/lib/db/client";
import { participants } from "@/lib/db/schema";
import {
  authorizeGroup,
  AuthorizationError,
  type Actor,
  type GroupAccess,
} from "@/lib/security/authorization";
import {
  NO_FILTER,
  searchNeedle,
  type RowView,
} from "@/components/expenses/list-filter";
import {
  loadNavigationGroupsAmong,
  type NavigationGroup,
} from "@/modules/balances/navigation";
import { loadTransactionPage } from "@/modules/expenses/transactions";
import { listGroupsForUser } from "@/modules/groups/service";

/**
 * "Search or jump to": the reader's groups, the people in them and the
 * transactions of the group they are in, answered at once for the command
 * palette.
 *
 * Nothing here is a second read model. The groups are the sidebar's own rows
 * (`loadNavigationGroupsAmong`), so a group reads the same in the palette as
 * in the column beside it, position words and all. The transactions are a page
 * of the transactions list (`loadTransactionPage`) with the search field
 * filled in, so the palette finds exactly what that screen's search would
 * find — a title, a repayment's sentence, a date as the reader writes it —
 * and in the same order. Only the people are read here, because no screen searches them
 * across groups.
 *
 * Matching is the list's: the query trimmed and lowered, found anywhere in
 * the name, accents kept ("hotel" does not find "Hôtel"), on both sides of the
 * wire — see `searchNeedle` and `transaction-filter.ts`.
 *
 * The palette asks on opening and on every pause in typing, and it used to
 * compute where the reader stands in every group each time — Home's whole
 * overview, conversions and all — to show at most six rows and, for a search
 * that names no group, none. Which groups the reader is in, and what they are
 * called, is one cheap read of their memberships (`listGroupsForUser`, the
 * list the overview starts from), and that is all the name match and the
 * people need. Balances are read only for the groups whose name matches, and
 * for none when none does — except for a reader with no display currency
 * stated, whose groups are all read as before, because the currency every
 * position is converted into then depends on all of them.
 *
 * Inside a group the transactions come from that group and no other: typing
 * a name there is a search of what is in front of the reader. From Home there
 * is no group in front of them, so the search goes to their groups instead —
 * a short page of each, for at most `PALETTE_LIMITS.searchedGroups` of them and
 * `PALETTE_LIMITS.entriesAcrossGroups` rows in all, which is one small read
 * per group on a pause in typing, not on every key. Without it a search for
 * "architect" from Home found nothing, though the transaction was one tap
 * away in a group the reader belongs to.
 */

/**
 * How many of each the palette lists: enough to pick from, few enough to read
 * at a glance and to keep every answer one short page of each query.
 */
export const PALETTE_LIMITS = {
  groups: 6,
  people: 5,
  entries: 5,
  /** From Home: how many of the reader's groups are searched for entries. */
  searchedGroups: 12,
  /** From Home: rows taken from each group that has any. */
  entriesPerGroup: 3,
  /** From Home: rows in all, across the groups, so the palette stays short. */
  entriesAcrossGroups: 8,
} as const;

/** Longer than any group's or person's name; a search, not a payload. */
export const PALETTE_QUERY_MAX = 100;

/** Somebody in one of the reader's groups, and which group. */
export interface PalettePerson {
  /** The participant, which their page in that group is addressed by. */
  readonly id: string;
  readonly name: string;
  readonly groupId: string;
  readonly groupName: string;
}

/** One group's transactions that match, as the list draws them. */
export interface PaletteEntries {
  readonly groupId: string;
  readonly groupName: string;
  /** The reader's own participant, so a row can say "You paid". */
  readonly self: string | null;
  readonly rows: readonly RowView[];
}

export interface PaletteResults {
  readonly groups: readonly NavigationGroup[];
  readonly people: readonly PalettePerson[];
  /**
   * The transactions that match, a group at a time: the current group's when
   * the screen belongs to one, otherwise the reader's groups' that have any.
   * Empty for an empty query.
   */
  readonly entries: readonly PaletteEntries[];
}

export interface PaletteSearchOptions {
  readonly db?: Database;
  /** A day as the reader writes it; the request's own notation when absent. */
  readonly dateText?: (date: string) => string;
}

/**
 * What the palette shows for `query`.
 *
 * `access` is the group the screen belongs to, already verified by the caller
 * through `authorizeGroup` — the one group whose transactions are searched,
 * and whose people come first. Null outside a group, where the reader's groups
 * are searched instead.
 *
 * An empty query lists the groups and nothing else: people and transactions
 * are too many to offer before anything has been typed, and the actions the
 * palette always offers are the browser's to draw.
 */
export async function searchPalette(
  actor: Actor,
  access: GroupAccess | null,
  query: string,
  options: PaletteSearchOptions = {},
): Promise<PaletteResults> {
  const needle = searchNeedle({ ...NO_FILTER, query });

  // A guest has one group and no list of them; their palette searches the
  // group they are in. Archived groups are left out, as the sidebar leaves
  // them out: neither offers them as somewhere to go.
  const groups =
    actor.kind === "user"
      ? (await listGroupsForUser(actor.userId, { db: options.db })).filter(
          (group) => group.archivedAt === null,
        )
      : [];
  const named = groups.filter(
    (group) => needle === "" || group.name.toLowerCase().includes(needle),
  );
  // Ranked as Home ranks them, which needs their positions, before the cut.
  const matching = (
    actor.kind === "user"
      ? await loadNavigationGroupsAmong(actor.userId, named)
      : []
  ).slice(0, PALETTE_LIMITS.groups);

  if (needle === "") {
    return { groups: matching, people: [], entries: [] };
  }

  const [people, entries] = await Promise.all([
    findPeople(actor, access, groups, needle, options.db ?? getDb()),
    access
      ? searchGroupEntries(access, query, PALETTE_LIMITS.entries, options)
      : searchAcrossGroups(actor, groups, query, options),
  ]);

  return { groups: matching, people, entries };
}

async function searchGroupEntries(
  access: GroupAccess,
  query: string,
  limit: number,
  options: PaletteSearchOptions,
): Promise<PaletteEntries[]> {
  const page = await loadTransactionPage(access, {
    filter: { ...NO_FILTER, query },
    limit,
    dateText: options.dateText,
    db: options.db,
  });
  if (page.rows.length === 0) return [];
  return [
    {
      groupId: access.groupId,
      groupName: access.group.name,
      self: access.participantId,
      rows: page.rows,
    },
  ];
}

/**
 * The transactions matching `query` in the reader's own groups, for a screen
 * that is not in one.
 *
 * Each group is authorized as any other request for it would be; one that
 * refuses (a key pinned to a single group, a membership that ended a moment
 * ago) is simply not searched. Groups come in the order the reader's list has
 * them, and the rows are cut after a few from each so that one busy group does
 * not push every other out of a short list.
 */
async function searchAcrossGroups(
  actor: Actor,
  groups: readonly { readonly id: string }[],
  query: string,
  options: PaletteSearchOptions,
): Promise<PaletteEntries[]> {
  if (actor.kind !== "user") return [];

  const found = await Promise.all(
    groups.slice(0, PALETTE_LIMITS.searchedGroups).map(async (one) => {
      try {
        const access = await authorizeGroup(actor, one.id, { db: options.db });
        return await searchGroupEntries(
          access,
          query,
          PALETTE_LIMITS.entriesPerGroup,
          options,
        );
      } catch (error) {
        if (error instanceof AuthorizationError) return [];
        throw error;
      }
    }),
  );

  let room: number = PALETTE_LIMITS.entriesAcrossGroups;
  const kept: PaletteEntries[] = [];
  for (const entries of found.flat()) {
    if (room <= 0) break;
    const rows = entries.rows.slice(0, room);
    room -= rows.length;
    kept.push({ ...entries, rows });
  }
  return kept;
}

/**
 * The people whose name holds `needle`, in any group the reader is in.
 *
 * The groups are the ones the reader was just listed — their memberships, read
 * by `listGroupsForUser`, archived ones left out — plus the group the screen
 * belongs to, which the caller authorized and which may be archived and so
 * missing from that list.
 * Nobody is found in a group the reader is not in.
 *
 * The reader is left out of their own search, and so is anybody removed from
 * a group. People in the current group come first: they are the ones a reader
 * typing a name inside a group is most likely looking for.
 */
async function findPeople(
  actor: Actor,
  access: GroupAccess | null,
  groups: readonly { readonly id: string; readonly name: string }[],
  needle: string,
  db: Database,
): Promise<PalettePerson[]> {
  const names = new Map<string, string>();
  for (const group of groups) names.set(group.id, group.name);
  if (access) names.set(access.groupId, access.group.name);
  if (names.size === 0) return [];

  const notSelf =
    actor.kind === "user"
      ? or(isNull(participants.userId), ne(participants.userId, actor.userId))
      : ne(participants.id, actor.participantId);

  const rows = await db
    .select({
      id: participants.id,
      name: participants.displayName,
      groupId: participants.groupId,
    })
    .from(participants)
    .where(
      and(
        inArray(participants.groupId, [...names.keys()]),
        isNull(participants.removedAt),
        notSelf,
        // As the transactions search lowers a title: full Unicode case
        // mapping, so "ÉLODIE" finds "élodie" — see `transaction-filter.ts`.
        sql`strpos(lower(${participants.displayName} COLLATE pg_unicode_fast), ${needle}) > 0`,
      ),
    )
    .orderBy(
      ...(access
        ? [desc(sql`${participants.groupId} = ${access.groupId}`)]
        : []),
      asc(participants.displayName),
      asc(participants.id),
    )
    .limit(PALETTE_LIMITS.people);

  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    groupId: row.groupId,
    groupName: names.get(row.groupId) ?? "",
  }));
}
