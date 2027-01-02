import type { EditingEntry } from "@/components/entries/add-entry-form";
import { ENTRY_COPY_STORE, idbDelete, idbGet, idbGetAll, idbPut } from "./idb";

/**
 * The expenses opened on this device, as the edit form reads them.
 *
 * Only what somebody has looked at, one at a time, and only the latest few:
 * this is not a copy of the group. It is what lets "that should have been 40"
 * be fixed on the train home for the bill opened at the table.
 *
 * A copy goes stale like any other, and that is safe here because it carries
 * the version it was read at: an edit made from an old copy is refused by the
 * server and shown to the person, never written over what happened since.
 */
export interface EntryCopy {
  readonly expenseId: string;
  readonly groupId: string;
  readonly groupName: string;
  /** The reader's account, or null for a guest. See `snapshotActor`. */
  readonly userId: string | null;
  /** The reader's own participant row. */
  readonly selfId: string;
  /** The group's people, and anyone else already on this expense. */
  readonly members: readonly { id: string; displayName: string }[];
  readonly currencyMode: "separate" | "converted";
  readonly baseCurrency: string | null;
  readonly timezone: string;
  readonly entry: EditingEntry;
  readonly capturedAt: number;
}

/** How many expenses the device keeps, most recently opened first. */
export const COPY_LIMIT = 100;

export function loadCopy(expenseId: string): Promise<EntryCopy | null> {
  return idbGet<EntryCopy>(ENTRY_COPY_STORE, expenseId);
}

export async function listCopies(): Promise<EntryCopy[]> {
  const copies = await idbGetAll<EntryCopy>(ENTRY_COPY_STORE);
  return copies.sort((a, b) => b.capturedAt - a.capturedAt);
}

export async function removeCopy(expenseId: string): Promise<void> {
  await idbDelete(ENTRY_COPY_STORE, expenseId);
}

/**
 * Keeps this reading of an expense, unless the one held is newer — a page
 * served from the page cache is the expense as it was.
 */
export async function saveCopy(copy: EntryCopy): Promise<void> {
  const held = await loadCopy(copy.expenseId);
  // Versions are the database's timestamps as text, which sort as text.
  if ((held?.entry.version ?? "") > (copy.entry.version ?? "")) return;
  await idbPut(ENTRY_COPY_STORE, copy);
  for (const old of (await listCopies()).slice(COPY_LIMIT)) {
    await removeCopy(old.expenseId);
  }
}
