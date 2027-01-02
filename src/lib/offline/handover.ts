import { forgetPages } from "./forget";
import { listCopies, removeCopy } from "./entry-copies";
import { SNAPSHOT_STORE, idbDelete } from "./idb";
import { listSnapshots } from "./snapshot";

/**
 * Taking the last person's screens off a device that has changed hands without
 * anybody signing out.
 *
 * Signing out empties the device (`forget.ts`). A session that ends some other
 * way empties nothing: it expires, or it is revoked from another device, and
 * the next person signs in over what was left. Two of those things are not
 * stamped with an owner the way a queued entry is (`owner.ts`), so they were
 * there for whoever came next:
 *
 *  - **The page cache**, which knows a page by its address alone. `/dashboard`
 *    is one address for everybody, so with the radio off the next person read
 *    the last one's groups and balances on it.
 *  - **The group snapshots**, which the offline screen lists. It offered the
 *    last person's groups, names and all, and an entry typed there was queued
 *    as theirs.
 *  - **The opened expenses**, listed on the same screen with their
 *    descriptions and amounts.
 *
 * The outbox and the drafts stay. They say whose they are, nobody else is
 * shown them, and they wait for their author, who may well be back.
 */

const KEY = "balancia-device-owner";

/** What stands for a guest, who has a seat rather than an account. */
const GUEST = "guest";

/** Null when nothing says, a browser that keeps no storage included. */
function lastOwner(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

/**
 * Says who is signed in here, and clears what was kept for anybody else.
 *
 * `userId` is null for a guest. Does nothing when it is the same person as
 * last time. Written down last, so a page closed half way through is done
 * again. Never throws.
 */
export async function handOver(userId: string | null): Promise<void> {
  const owner = userId ?? GUEST;
  if (lastOwner() === owner) return;

  await forgetPages();
  for (const snapshot of await listSnapshots()) {
    if ((snapshot.userId ?? null) !== userId) {
      await idbDelete(SNAPSHOT_STORE, snapshot.groupId);
    }
  }

  for (const copy of await listCopies()) {
    if (copy.userId !== userId) await removeCopy(copy.expenseId);
  }

  try {
    localStorage.setItem(KEY, owner);
  } catch {
    // Asked again on the next screen, which costs the page cache and no more.
  }
}
