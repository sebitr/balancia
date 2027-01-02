"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useDateFormatter, useNumberLocale } from "@/i18n/format-context";
import {
  keepMine,
  recordAnyway,
  removeQueued,
  requestFlush,
  type QueuedEdit,
  type QueuedEntry,
} from "@/lib/offline/outbox";
import type { BlockReason } from "@/lib/offline/replay";
import {
  isExpenseCategory,
  isValidSubcategory,
} from "@/modules/categorization/taxonomy";
import { formatMoney, money } from "@/modules/currencies/money";
import { differences, type ServerExpense } from "./conflict-fields";
import { useOnline } from "./use-online";

/** What a held-back change says about why, one sentence per reason. */
const BLOCKED_BECAUSE = {
  noAccess: "blockedNoAccess",
  archived: "blockedArchived",
  refused: "blockedRefused",
  conflict: "blockedConflict",
  gone: "blockedGone",
  duplicate: "blockedDuplicate",
} as const satisfies Record<BlockReason, string>;

/**
 * One change waiting on this device: what it would do, why it is held if it
 * is, and what the person can do about it.
 *
 * Nothing removes a queued change except the server accepting it and the
 * person saying so here.
 */
export function PendingRow({
  entry,
  groupName,
}: {
  entry: QueuedEntry;
  /** Said when the change belongs to some other group than this screen's. */
  groupName?: string;
}) {
  const t = useTranslations("outbox");
  const locale = useNumberLocale();
  const dates = useDateFormatter();

  const conflict =
    entry.kind === "edit" &&
    entry.status === "blocked" &&
    entry.blockedFor === "conflict"
      ? entry
      : null;
  const theirs = useServerExpense(conflict);
  const comparing = conflict !== null && typeof theirs === "object";

  const amount = formatMoney(
    money(BigInt(entry.payload.amount), entry.payload.currency),
    { locale },
  );
  const person = (id: string) => entry.people?.[id] ?? "?";
  const title =
    entry.kind === "repayment"
      ? t("repaymentTitle", {
          from: person(entry.payload.fromParticipantId),
          to: person(entry.payload.toParticipantId),
        })
      : entry.payload.description;
  const kind =
    entry.kind === "repayment"
      ? t("kindRepayment")
      : entry.kind === "edit"
        ? t("kindEdit")
        : entry.payload.direction === "in"
          ? t("kindIncome")
          : t("kindExpense");
  const day =
    entry.kind === "repayment"
      ? entry.payload.settledOn
      : entry.payload.expenseDate;

  return (
    <li className="flex flex-col gap-2 rounded-xl border p-3">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium">{title}</span>
        <span className="shrink-0 font-mono text-sm">{amount}</span>
      </div>
      <span className="text-xs text-muted-foreground">
        {[groupName, kind, dates.plain(day)].filter(Boolean).join(" · ")}
      </span>

      {entry.status === "blocked" && (
        <p className="text-xs text-pretty text-destructive-ink">
          {t(BLOCKED_BECAUSE[entry.blockedFor ?? "refused"])}
        </p>
      )}

      {conflict && <Comparison mine={conflict} theirs={theirs} />}

      {conflict && comparing ? (
        <div className="flex gap-2">
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            onClick={() => {
              // Over the version shown above, so that a third change made
              // meanwhile is refused again rather than written over.
              void keepMine(conflict, theirs.version).then(requestFlush);
            }}
          >
            {t("useMine")}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="flex-1"
            onClick={() => void removeQueued(entry.clientKey)}
          >
            {t("keepTheirs")}
          </Button>
        </div>
      ) : (
        <>
          {entry.kind === "repayment" && entry.blockedFor === "duplicate" && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void recordAnyway(entry).then(requestFlush)}
            >
              {t("recordAnyway")}
            </Button>
          )}
          <Discard entry={entry} />
        </>
      )}
    </li>
  );
}

/**
 * Dropping a change, asked twice: for most of them this is the only copy. A
 * toast could not offer an Undo here — it would sit under the sheet.
 */
function Discard({ entry }: { entry: QueuedEntry }) {
  const t = useTranslations("outbox");
  const [asking, setAsking] = useState(false);

  /*
   * Whether the server may hold it already: a request went out and no refusal
   * says it was not written. A group since archived or lost refuses a replay
   * without saying what the first attempt did.
   */
  const maySent =
    Boolean(entry.sentAt) &&
    (entry.status !== "blocked" ||
      entry.blockedFor === "archived" ||
      entry.blockedFor === "noAccess");

  if (!asking) {
    return (
      <Button variant="ghost" size="sm" onClick={() => setAsking(true)}>
        {t("discard")}
      </Button>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-pretty">
        {t(maySent ? "discardAskSent" : "discardAsk")}
      </p>
      <div className="flex gap-2">
        <Button
          variant="outline"
          size="sm"
          className="flex-1"
          onClick={() => setAsking(false)}
        >
          {t("discardKeep")}
        </Button>
        <Button
          variant="destructive"
          size="sm"
          className="flex-1"
          onClick={() => void removeQueued(entry.clientKey)}
        >
          {t("discardConfirm")}
        </Button>
      </div>
    </div>
  );
}

/** The expense as the server has it now, or why that cannot be shown. */
type Theirs = ServerExpense | "offline" | "loading" | "gone" | "failed";

async function readExpense(url: string): Promise<Theirs> {
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      redirect: "error",
      cache: "no-store",
    });
    if (response.status === 404) return "gone";
    if (!response.ok) return "failed";
    const body = (await response.json()) as { expense?: ServerExpense };
    return body.expense?.version ? body.expense : "failed";
  } catch {
    return "failed";
  }
}

function useServerExpense(entry: QueuedEdit | null): Theirs {
  const online = useOnline();
  const [read, setRead] = useState<Theirs>("loading");
  const url = entry
    ? `/api/groups/${entry.groupId}/expenses/${entry.expenseId}`
    : null;

  useEffect(() => {
    if (!url || !online) return;
    let live = true;
    void readExpense(url).then((found) => {
      if (live) setRead(found);
    });
    return () => {
      live = false;
    };
  }, [url, online]);

  return online ? read : "offline";
}

const WHY_NOT = {
  offline: "compareOffline",
  loading: "comparing",
  gone: "compareGone",
  failed: "compareFailed",
} as const;

function Comparison({ mine, theirs }: { mine: QueuedEdit; theirs: Theirs }) {
  const t = useTranslations("outbox");
  const tTypes = useTranslations("addEntry.types");
  const tCategories = useTranslations("expenses.categories");
  const tSubcategories = useTranslations("expenses.subcategories");
  const locale = useNumberLocale();
  const dates = useDateFormatter();

  if (typeof theirs === "string") {
    return (
      <p className="text-xs text-pretty text-muted-foreground">
        {t(WHY_NOT[theirs])}
      </p>
    );
  }

  const found = differences(mine, theirs, {
    money: (minor, currency) =>
      formatMoney(money(BigInt(minor), currency), { locale }),
    date: (day) => dates.plain(day),
    kind: (direction) => tTypes(direction === "in" ? "income" : "expense"),
    category: (category, subcategory) =>
      !isExpenseCategory(category)
        ? category
        : subcategory && isValidSubcategory(category, subcategory)
          ? `${tCategories(category)} · ${tSubcategories(
              `${category}.${subcategory}` as Parameters<
                typeof tSubcategories
              >[0],
            )}`
          : tCategories(category),
  });

  if (found.length === 0) {
    return (
      <p className="text-xs text-pretty text-muted-foreground">
        {t("noDifference")}
      </p>
    );
  }

  return (
    <dl className="flex flex-col gap-2 rounded-lg bg-muted p-2.5 text-xs">
      {found.map((difference) => (
        <div key={difference.field}>
          <dt className="font-medium">{t(`fields.${difference.field}`)}</dt>
          <dd className="flex gap-1.5">
            <span className="text-muted-foreground">{t("onServer")}:</span>
            <span className="min-w-0 break-words">{difference.theirs}</span>
          </dd>
          <dd className="flex gap-1.5">
            <span className="text-muted-foreground">{t("yours")}:</span>
            <span className="min-w-0 break-words">{difference.yours}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
}
