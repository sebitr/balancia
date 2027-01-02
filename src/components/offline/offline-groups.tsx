"use client";

import { useEffect, useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import {
  ENTRY_DESK,
  ENTRY_SHEET_CLASS,
  openOnAmount,
} from "@/components/entries/entry-sheet";
import { parseAmountToMinor } from "@/components/expenses/expense-form-logic";
import { useNumberLocale } from "@/i18n/format-context";
import { listCopies, type EntryCopy } from "@/lib/offline/entry-copies";
import { listSnapshots, type GroupSnapshot } from "@/lib/offline/snapshot";
import {
  isCopyFor,
  snapshotActor,
  type DeviceActor,
} from "@/lib/offline/owner";
import { formatMoney, money } from "@/modules/currencies/money";
import type en from "../../../messages/en.json";
import { DeviceActorProvider } from "./device-actor";
import { OfflineAddForm, OfflineEditForm } from "./offline-forms";
import { PendingStrip } from "./pending-strip";

/** One group, as far as this device can say anything about it. */
interface Held {
  readonly groupId: string;
  readonly groupName: string;
  /** What the add form opens from; absent if it was never opened here. */
  readonly snapshot: GroupSnapshot | null;
  readonly copies: readonly EntryCopy[];
  readonly actor: DeviceActor;
}

/** What is open over the screen, and as whom. */
type Open = { readonly group: Held; readonly expenseId: string | null };

/** How many opened expenses a group lists, most recent first. */
const SHOWN = 5;

function byGroup(
  snapshots: readonly GroupSnapshot[],
  copies: readonly EntryCopy[],
): Held[] {
  const ids = new Set([...snapshots, ...copies].map((item) => item.groupId));
  return [...ids].map((groupId) => {
    const snapshot = snapshots.find((s) => s.groupId === groupId) ?? null;
    const held = copies.filter((copy) => copy.groupId === groupId);
    const source = snapshot ?? held[0]!;
    const actor = snapshotActor(source);
    return {
      groupId,
      groupName: source.groupName,
      snapshot,
      // Only what would open: see `isCopyFor`.
      copies: held.filter((copy) => isCopyFor(copy, actor)),
      actor,
    };
  });
}

/**
 * What this device can still do for its groups, on the screen that has no
 * network.
 *
 * The offline shell used to be a full stop: it said the connection was gone
 * and that nothing typed here would be kept, and it was telling the truth. It
 * is the screen a cold start with no signal lands on — the app reopened at a
 * table in another country, which is the exact moment somebody wants to record
 * what they just paid for.
 *
 * So it lists what it has. Each group opens the same entry form every other
 * screen opens, filled from the snapshot taken the last time its add screen
 * was loaded with a server behind it; under it, the expenses opened on this
 * device can be changed, and what is waiting to be sent can be seen and
 * dropped. Everything saved goes into the queue that drains on reconnect.
 *
 * The strings of the screen itself arrive as a prop: its parent has already
 * picked a catalogue from the cookie (see `offline-notice.tsx`).
 */
export function OfflineGroups({
  messages,
}: {
  messages: (typeof en)["offline"];
}) {
  const locale = useNumberLocale();
  const [groups, setGroups] = useState<Held[] | null>(null);
  const [open, setOpen] = useState<Open | null>(null);

  useEffect(() => {
    void Promise.all([listSnapshots(), listCopies()]).then(
      ([snapshots, copies]) => setGroups(byGroup(snapshots, copies)),
    );
  }, []);

  // Null while the store is being read: a flash of "no groups" followed by a
  // list is worse than a beat of nothing, and this read is fast.
  if (groups === null) return null;

  if (groups.length === 0) {
    return (
      <p className="text-sm text-pretty text-muted-foreground">
        {messages.noGroups}
      </p>
    );
  }

  return (
    <div className="w-full space-y-3 text-left">
      <h2 className="text-center text-sm font-medium text-muted-foreground">
        {messages.groupsTitle}
      </h2>
      <ul className="space-y-4">
        {groups.map((group) => (
          <li key={group.groupId} className="space-y-2">
            <DeviceActorProvider {...group.actor}>
              <PendingStrip elsewhere="none" />
            </DeviceActorProvider>
            {group.snapshot ? (
              <button
                type="button"
                onClick={() => setOpen({ group, expenseId: null })}
                className="flex w-full items-center justify-between gap-3 rounded-xl border bg-card px-4 py-3 text-left font-medium transition-colors hover:bg-accent"
              >
                <span className="truncate">{group.groupName}</span>
                <Plus aria-hidden="true" className="size-4 shrink-0" />
              </button>
            ) : (
              <h3 className="px-1 font-medium">{group.groupName}</h3>
            )}
            {group.copies.length > 0 && (
              <ul aria-label={messages.openedHere} className="space-y-1 pl-3">
                {group.copies.slice(0, SHOWN).map((copy) => (
                  <li key={copy.expenseId}>
                    <button
                      type="button"
                      onClick={() =>
                        setOpen({ group, expenseId: copy.expenseId })
                      }
                      className="flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2 text-left text-sm transition-colors hover:bg-accent"
                    >
                      <span className="truncate">{copy.entry.description}</span>
                      <span className="flex shrink-0 items-center gap-2 text-muted-foreground">
                        <span className="font-mono">
                          {asMoney(copy, locale)}
                        </span>
                        <Pencil aria-hidden="true" className="size-3.5" />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>

      <Sheet open={open !== null} onOpenChange={(o) => !o && setOpen(null)}>
        <SheetContent
          side="bottom"
          showCloseButton={false}
          desk={ENTRY_DESK}
          className={ENTRY_SHEET_CLASS}
          openOn={openOnAmount}
        >
          {open && (
            /*
             * Nothing on this screen was rendered by a server, so who is
             * typing comes from the snapshot or the copy: the person the
             * group's screen was last opened for on this device. What they
             * queue here is sent as them and nobody else. See `snapshotActor`.
             */
            <DeviceActorProvider {...open.group.actor}>
              {open.expenseId !== null ? (
                <OfflineEditForm
                  expenseId={open.expenseId}
                  onClose={() => setOpen(null)}
                />
              ) : (
                <OfflineAddForm
                  snapshot={open.group.snapshot!}
                  onClose={() => setOpen(null)}
                />
              )}
            </DeviceActorProvider>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}

function asMoney(copy: EntryCopy, locale: string): string {
  const { amountText, currency } = copy.entry;
  const minor = parseAmountToMinor(amountText, currency);
  return minor.ok
    ? formatMoney(money(minor.value, currency), { locale })
    : `${amountText} ${currency}`;
}
