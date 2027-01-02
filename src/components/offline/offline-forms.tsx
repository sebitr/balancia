"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { WifiOff } from "lucide-react";
import { AddEntryForm } from "@/components/entries/add-entry-form";
import { editingFromQueued } from "@/components/entries/editing-entry";
import { loadCopy, type EntryCopy } from "@/lib/offline/entry-copies";
import { listQueued, type QueuedEdit } from "@/lib/offline/outbox";
import { belongsTo, isCopyFor, type DeviceActor } from "@/lib/offline/owner";
import type { GroupSnapshot } from "@/lib/offline/snapshot";
import { useDeviceActor } from "./device-actor";

/**
 * The entry form as it opens with no server behind it, filled from what the
 * device holds: a group's snapshot for a new entry, the copy of an opened
 * expense for a change to one. Shared by the in-group drawer
 * (`offline-entry.tsx`, which fetches this module only when it opens) and the
 * offline screen.
 */

/**
 * Both receipt readers are off in either. The server-side one is a network call
 * by definition; the on-device one would work, but its models are tens of
 * megabytes fetched on first use and there is no fetching anything here. A scan
 * button that can only fail is worse than no scan button.
 */
const receiptScanning = false;

export function OfflineAddForm({
  snapshot,
  onClose,
}: {
  snapshot: GroupSnapshot;
  onClose: () => void;
}) {
  return (
    <AddEntryForm
      groupId={snapshot.groupId}
      groupName={snapshot.groupName}
      members={snapshot.members}
      selfId={snapshot.selfId}
      currencyMode={snapshot.currencyMode}
      baseCurrency={snapshot.baseCurrency}
      defaultCurrency={snapshot.defaultCurrency}
      timezone={snapshot.timezone}
      // No balances on the device, because a balance from this morning is a
      // wrong number rather than an old one. A repayment is still a fact —
      // money changed hands — so it can be recorded, with the two people and
      // the amount typed rather than picked off a list of debts.
      outstanding={[]}
      balancesUnknown
      frequentCategories={snapshot.frequentCategories}
      receiptScanning={receiptScanning}
      onClose={onClose}
      onSaved={onClose}
    />
  );
}

interface Held {
  readonly copy: EntryCopy;
  /** The edit of it still waiting, which the form then starts from. */
  readonly queued: QueuedEdit | null;
}

async function readHeld(
  expenseId: string,
  actor: DeviceActor | null,
): Promise<Held | null> {
  const copy = await loadCopy(expenseId);
  if (!copy || !actor || !isCopyFor(copy, actor)) return null;
  const queued = (await listQueued())
    .filter(
      (entry): entry is QueuedEdit =>
        entry.kind === "edit" &&
        entry.expenseId === expenseId &&
        belongsTo(entry.owner, actor),
    )
    .at(-1);
  return { copy, queued: queued ?? null };
}

export function OfflineEditForm({
  expenseId,
  onClose,
}: {
  expenseId: string;
  onClose: () => void;
}) {
  const actor = useDeviceActor();
  const [held, setHeld] = useState<Held | null | "loading">("loading");

  useEffect(() => {
    let live = true;
    void readHeld(expenseId, actor).then((found) => {
      if (live) setHeld(found);
    });
    return () => {
      live = false;
    };
  }, [expenseId, actor]);

  if (held === "loading") return null;
  if (held === null) return <NotOpened />;

  const { copy, queued } = held;
  const known = new Set(copy.members.map((member) => member.id));
  const entry = queued ? editingFromQueued(copy.entry, queued) : copy.entry;

  return (
    <AddEntryForm
      groupId={copy.groupId}
      groupName={copy.groupName}
      members={[
        ...copy.members,
        // Somebody the queued edit names and this copy has not heard of.
        ...Object.entries(queued?.people ?? {})
          .filter(([id]) => !known.has(id))
          .map(([id, displayName]) => ({ id, displayName })),
      ]}
      selfId={copy.selfId}
      currencyMode={copy.currencyMode}
      baseCurrency={copy.baseCurrency}
      defaultCurrency={entry.currency}
      timezone={copy.timezone}
      outstanding={[]}
      // Turning it into a repayment is a change of table, and the server's.
      entryTypes={["expense", "income"]}
      editing={entry}
      fromDevice={{ replaces: queued?.clientKey }}
      receiptScanning={receiptScanning}
      onClose={onClose}
      onSaved={onClose}
    />
  );
}

/**
 * An expense this device never opened, or not for this person. The copy is
 * written when the expense's own screen is shown with a network.
 */
function NotOpened() {
  const t = useTranslations("outbox");

  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
      <span className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
        <WifiOff aria-hidden="true" className="size-6" />
      </span>
      <h2 className="font-heading text-lg font-semibold">
        {t("notOpenedTitle")}
      </h2>
      <p className="text-sm text-pretty text-muted-foreground">
        {t("notOpenedBody")}
      </p>
    </div>
  );
}
