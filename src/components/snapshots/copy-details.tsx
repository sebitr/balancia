"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "lucide-react";

/**
 * "What comes back" and "What does not", on every sheet that makes a new
 * group from an earlier one: a group taken out of a cloud backup
 * (`RestoreCopySheet`) and an earlier version this server kept
 * (`CopyVersionSheet`). One restorer makes both copies, so one list says
 * what either brings back, in the same words.
 *
 * The receipts are the one line only the server can answer, so they arrive
 * later than the rest: `receipts` is null while they are being counted.
 */
export function CopyDetails({
  entries,
  people,
  receipts,
  checkingReceipts,
  recurring,
  recurringSkipped,
}: {
  entries: number;
  people: number;
  receipts: { readonly total: number; readonly available: number } | null;
  /** The server is still counting, and there are receipts to count. */
  checkingReceipts: boolean;
  recurring: number;
  recurringSkipped: number;
}) {
  const t = useTranslations("cloudBackup.restore.copy");
  const missingReceipts = receipts ? receipts.total - receipts.available : 0;

  return (
    <>
      <section className="space-y-1">
        <h3 className="text-xs font-semibold">{t("backTitle")}</h3>
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-pretty text-muted-foreground">
          <li>{t("backEntries", { count: entries })}</li>
          <li>{t("backPeople", { count: people })}</li>
          {receipts && receipts.available > 0 && (
            <li>{t("backReceipts", { count: receipts.available })}</li>
          )}
        </ul>
      </section>

      <section className="space-y-1">
        <h3 className="text-xs font-semibold">{t("notTitle")}</h3>
        <ul className="list-disc space-y-0.5 pl-4 text-xs text-pretty text-muted-foreground">
          {recurring > 0 && (
            <li>{t("recurringPaused", { count: recurring })}</li>
          )}
          {recurringSkipped > 0 && (
            <li>{t("recurringSkipped", { count: recurringSkipped })}</li>
          )}
          {checkingReceipts && <li>{t("receiptsChecking")}</li>}
          {missingReceipts > 0 && receipts && (
            <li>
              {t("receiptsMissing", {
                missing: missingReceipts,
                total: receipts.total,
              })}
            </li>
          )}
          <li>{t("noLinks")}</li>
        </ul>
      </section>

      {/* Said as well as shown: the sheet does not move when it changes. */}
      <p role="status" className="sr-only">
        {checkingReceipts ? t("receiptsChecking") : ""}
      </p>
    </>
  );
}

/**
 * "Which one is you?", asked when the reader's own place cannot be found
 * for them: always for a group out of a backup, and for an earlier version
 * that does not have the place the reader holds today.
 */
export function WhichOneIsYou({
  places,
  value,
  onChange,
}: {
  places: readonly { readonly id: string; readonly displayName: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const t = useTranslations("cloudBackup.restore.copy");
  const youId = useId();
  const youHelpId = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={youId} className="block text-xs font-semibold">
        {t("youLabel")}
      </label>
      {/* A native select, as on the export card: the platform's own picker
          is better on a phone than anything drawn here, and `text-base`
          keeps Safari from zooming in on it. */}
      <div className="relative">
        <select
          id={youId}
          value={value}
          aria-describedby={youHelpId}
          onChange={(event) => onChange(event.target.value)}
          className="h-10 w-full appearance-none rounded-xl border border-input bg-transparent px-3 pr-9 text-base transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none md:text-sm dark:bg-input/30"
        >
          {places.map((person) => (
            <option key={person.id} value={person.id}>
              {person.displayName}
            </option>
          ))}
        </select>
        <ChevronDown
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-3 size-4 -translate-y-1/2 text-muted-foreground"
        />
      </div>
      <p id={youHelpId} className="text-xs text-pretty text-muted-foreground">
        {t("youHelp")}
      </p>
    </div>
  );
}
