"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { ConfirmSheet } from "@/components/settings/confirm-sheet";
import {
  CopyDetails,
  WhichOneIsYou,
} from "@/components/snapshots/copy-details";
import { useDateFormatter } from "@/i18n/format-context";
import type { RestoredGroup } from "@/modules/backup/restore";
import {
  previewCopy,
  restoreCopy,
  type CopyPreview,
  type CopyRefusal,
} from "./copy-request";

/** The longest group name the forms accept, and so the copy's. */
const MAX_NAME = 120;

/** Refusals that are about the file, which no answer on the sheet can fix. */
const ABOUT_THE_FILE: ReadonlySet<CopyRefusal> = new Set([
  "not-an-export",
  "too-new",
  "invalid",
  "too-large",
]);

const PROBLEM_KEY = {
  "not-an-export": "problem.invalid",
  invalid: "problem.invalid",
  "too-new": "problem.tooNew",
  "too-large": "problem.tooLarge",
  "invalid-name": "problem.invalidName",
  "unknown-place": "problem.unknownPlace",
  failed: "problem.failed",
} as const satisfies Record<CopyRefusal, string>;

type PreviewState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly preview: CopyPreview }
  /** The server could not say; the restore itself can still be tried. */
  | { readonly status: "unknown" };

/**
 * "Restore as a new group": what the copy will be called, which place is the
 * reader's, and what comes back and what does not — asked once, before
 * anything is made.
 *
 * A sheet that asks first, unlike the settings around it, because pressing on
 * makes a group, and a group is not something one press takes back. The way
 * out is named for what it keeps: the backup stays as it is.
 *
 * What comes back is asked of the server when the sheet opens, with the same
 * group it will post on Restore, and nothing is written. That is how the
 * sheet can say how many receipts are still on this server — only the server
 * knows — and how a file that does not add up is refused here, before the
 * press, rather than after it.
 *
 * Neither answer saves on its own: the name and the place are this sheet's
 * question, and nothing is kept until Restore is pressed.
 */
export function RestoreCopySheet({
  group,
  backupCreatedAt,
  open,
  onOpenChange,
}: {
  group: RestoredGroup;
  /** When the backup was made, for the copy's suggested name. */
  backupCreatedAt: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("cloudBackup.restore.copy");
  const dates = useDateFormatter();
  const router = useRouter();
  const nameId = useId();

  const places = useMemo(
    () => group.people.filter((person) => !person.removed),
    [group.people],
  );
  const owner = places.find((person) => person.role === "owner") ?? places[0];

  const suggestedName = useMemo(() => {
    const when = new Date(backupCreatedAt || group.exportedAt);
    if (Number.isNaN(when.getTime())) return group.name.slice(0, MAX_NAME);
    const date = dates.at(when);
    // The date is the part that tells the copy from the original, so it is
    // the name that gives way when the two will not fit.
    const room = MAX_NAME - t("nameDefault", { name: "", date }).length;
    return t("nameDefault", {
      name: group.name.slice(0, Math.max(room, 1)).trim(),
      date,
    });
  }, [backupCreatedAt, group.exportedAt, group.name, dates, t]);

  const [name, setName] = useState(suggestedName);
  const [you, setYou] = useState(owner?.id ?? "");
  const [preview, setPreview] = useState<PreviewState>({ status: "loading" });
  const [problem, setProblem] = useState<CopyRefusal | null>(null);

  // Asked once per opening — the card mounts a fresh sheet each time, which
  // starts out loading. The answers on the sheet do not change what comes
  // back, so typing a name is not a reason to ask again.
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    previewCopy(group, { you: owner?.id ?? "", name: "" }, controller.signal)
      .then((result) => {
        if (result.ok) {
          setPreview({ status: "ready", preview: result.preview });
        } else if (ABOUT_THE_FILE.has(result.code)) {
          setPreview({ status: "unknown" });
          setProblem(result.code);
        } else {
          setPreview({ status: "unknown" });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setPreview({ status: "unknown" });
      });
    return () => controller.abort();
  }, [open, group, owner?.id]);

  const refusedFile = problem !== null && ABOUT_THE_FILE.has(problem);
  const canRestore =
    !refusedFile &&
    preview.status !== "loading" &&
    name.trim() !== "" &&
    you !== "";

  const restore = async () => {
    setProblem(null);
    const result = await restoreCopy(group, { you, name: name.trim() });
    if (!result.ok) {
      setProblem(result.code);
      return;
    }
    onOpenChange(false);
    router.push(`/groups/${result.groupId}`);
  };

  const receipts = preview.status === "ready" ? preview.preview.receipts : null;
  const recurring =
    preview.status === "ready"
      ? preview.preview.recurring
      : group.recurringCount;
  const recurringSkipped =
    preview.status === "ready" ? preview.preview.recurringSkipped : 0;

  return (
    <ConfirmSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("title", { name: group.name })}
      body={t("body")}
      confirmLabel={t("confirm")}
      cancelLabel={t("cancel")}
      confirmDisabled={!canRestore}
      onConfirm={restore}
    >
      <div className="flex max-h-[55dvh] flex-col gap-3.5 overflow-y-auto">
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="block text-xs font-semibold">
            {t("nameLabel")}
          </label>
          <Input
            id={nameId}
            value={name}
            maxLength={MAX_NAME}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        <WhichOneIsYou places={places} value={you} onChange={setYou} />

        <CopyDetails
          entries={group.expenseCount + group.settlementCount}
          people={group.people.length}
          receipts={receipts}
          checkingReceipts={
            preview.status === "loading" && group.receiptCount > 0
          }
          recurring={recurring}
          recurringSkipped={recurringSkipped}
        />
        {problem && (
          <p role="alert" className="text-xs text-pretty text-destructive-ink">
            {t(PROBLEM_KEY[problem])}
          </p>
        )}
      </div>
    </ConfirmSheet>
  );
}
