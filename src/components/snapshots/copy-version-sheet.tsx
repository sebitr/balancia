"use client";

import { useEffect, useId, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { ConfirmSheet } from "@/components/settings/confirm-sheet";
import { useDateFormatter } from "@/i18n/format-context";
import {
  copyDeletedVersionAction,
  copyVersionAction,
  previewDeletedVersionCopyAction,
  previewVersionCopyAction,
} from "@/modules/snapshots/actions";
import type {
  CopyPreviewView,
  CopyRefusalCode,
} from "@/modules/snapshots/copy-request";
import { CopyDetails, WhichOneIsYou } from "./copy-details";

/** The longest group name the forms accept, and so the copy's. */
const MAX_NAME = 120;

type PreviewState =
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly preview: CopyPreviewView }
  /** The server could not say; the copy itself can still be tried. */
  | { readonly status: "unknown" };

/** Refusals about the version itself, which no answer on the sheet can fix. */
const ABOUT_THE_VERSION: ReadonlySet<CopyRefusalCode> = new Set([
  "gone",
  "not-an-export",
  "too-new",
  "invalid",
]);

/**
 * Where the version comes from: a live group (S3), or a group the reader
 * deleted and this server is holding for them (T2).
 */
export type CopySource =
  | { readonly kind: "group"; readonly groupId: string }
  | { readonly kind: "deleted"; readonly deletedGroupId: string };

/**
 * Frame S3: making a copy of the group as it stood on an earlier day.
 *
 * The same question the restore screen asks of a group out of a backup, and
 * the same lists of what comes back (`CopyDetails`), with what only a version
 * kept here can add: the reader's own place is found for them when the
 * version has it — "You come back as Ada" — and the sheet names who will be
 * asked to take their place in the copy. Those are the members of the group
 * still in it today; everybody else comes back as a name.
 *
 * It asks first, unlike the settings around it, because pressing on makes a
 * group and asks people into it, and neither is one press to take back. The
 * way out says what it keeps: no copy is made, and the group is untouched
 * either way.
 *
 * Frame T2 is the same sheet over a group the reader deleted. It says
 * "Restore as a new group", because that is what it does for a group that is
 * gone, and where S3 names who will be asked it says that nobody is: who was
 * still in a group that no longer exists is not known to anything, so the
 * reader invites people from People. Its receipts went with the group, and
 * `CopyDetails` counts them as not coming back, as it counts any.
 */
export function CopyVersionSheet({
  source,
  versionId,
  groupName,
  coversDay,
  entryCount,
  peopleCount,
  open,
  onOpenChange,
}: {
  source: CopySource;
  versionId: string;
  /** The group's name as the version has it. */
  groupName: string;
  /** `YYYY-MM-DD`: the day the version stands for. */
  coversDay: string;
  entryCount: number;
  peopleCount: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("earlierVersions.copy");
  const tDeleted = useTranslations("earlierVersions.deleted.copy");
  const deleted = source.kind === "deleted";
  const sourceId =
    source.kind === "deleted" ? source.deletedGroupId : source.groupId;
  const tRestore = useTranslations("cloudBackup.restore.copy");
  const dates = useDateFormatter();
  const locale = useLocale();
  const router = useRouter();
  const nameId = useId();

  const day = dates.plain(coversDay, "long");
  const suggestedName = useMemo(() => {
    const short = dates.plain(coversDay);
    // The date is what tells the copy from the original, so the name is the
    // part that gives way when the two will not fit.
    const room =
      MAX_NAME - tRestore("nameDefault", { name: "", date: short }).length;
    return tRestore("nameDefault", {
      name: groupName.slice(0, Math.max(room, 1)).trim(),
      date: short,
    });
  }, [coversDay, groupName, dates, tRestore]);

  const [name, setName] = useState(suggestedName);
  const [you, setYou] = useState("");
  const [preview, setPreview] = useState<PreviewState>({ status: "loading" });
  const [problem, setProblem] = useState<CopyRefusalCode | null>(null);

  // Asked once per opening. The answers on the sheet do not change what comes
  // back, so typing a name is no reason to ask again.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    (source.kind === "deleted"
      ? previewDeletedVersionCopyAction(sourceId, versionId)
      : previewVersionCopyAction(sourceId, versionId)
    )
      .then((result) => {
        if (cancelled) return;
        const answer = result.ok ? result.data : undefined;
        if (answer?.ok) {
          setPreview({ status: "ready", preview: answer });
          setYou(answer.you?.id ?? answer.places[0]?.id ?? "");
        } else {
          setPreview({ status: "unknown" });
          if (answer && ABOUT_THE_VERSION.has(answer.code)) {
            setProblem(answer.code);
          }
        }
      })
      .catch(() => {
        if (!cancelled) setPreview({ status: "unknown" });
      });
    return () => {
      cancelled = true;
    };
  }, [open, source.kind, sourceId, versionId]);

  const ready = preview.status === "ready" ? preview.preview : null;
  const refused = problem !== null && ABOUT_THE_VERSION.has(problem);
  const canCopy =
    !refused &&
    preview.status !== "loading" &&
    name.trim() !== "" &&
    (ready?.you !== null || you !== "");

  const asked = ready
    ? ready.asked.filter((place) => ready.you !== null || place.id !== you)
    : [];

  const copy = async () => {
    setProblem(null);
    const answers = { you, name: name.trim() };
    const result = deleted
      ? await copyDeletedVersionAction(sourceId, versionId, answers)
      : await copyVersionAction(sourceId, versionId, answers);
    if (!result.ok || !result.data) {
      toast.error(result.error ?? t("failed"));
      return;
    }
    if (!result.data.ok) {
      setProblem(result.data.code);
      return;
    }
    onOpenChange(false);
    router.push(`/groups/${result.data.groupId}`);
  };

  const problemText = (code: CopyRefusalCode): string => {
    switch (code) {
      case "gone":
        return t("gone");
      case "invalid":
      case "not-an-export":
        return t("invalid");
      case "too-new":
        return t("tooNew");
      case "invalid-name":
        return tRestore("problem.invalidName");
      case "unknown-place":
        return tRestore("problem.unknownPlace");
      case "failed":
        return t("failed");
    }
  };

  return (
    <ConfirmSheet
      open={open}
      onOpenChange={onOpenChange}
      title={
        deleted
          ? tDeleted("title", { name: groupName, date: day })
          : t("title", { name: groupName, date: day })
      }
      body={deleted ? tDeleted("body") : t("body", { name: groupName })}
      confirmLabel={deleted ? tRestore("confirm") : t("confirm")}
      cancelLabel={deleted ? tRestore("cancel") : t("cancel")}
      confirmDisabled={!canCopy}
      onConfirm={copy}
    >
      <div className="flex max-h-[55dvh] flex-col gap-3.5 overflow-y-auto">
        <div className="space-y-1.5">
          <label htmlFor={nameId} className="block text-xs font-semibold">
            {tRestore("nameLabel")}
          </label>
          <Input
            id={nameId}
            value={name}
            maxLength={MAX_NAME}
            autoComplete="off"
            onChange={(event) => setName(event.target.value)}
          />
        </div>

        {ready?.you ? (
          <p className="text-xs text-pretty text-muted-foreground">
            {t("youKnown", { name: ready.you.displayName })}
          </p>
        ) : ready && ready.places.length > 0 ? (
          <WhichOneIsYou places={ready.places} value={you} onChange={setYou} />
        ) : null}

        <CopyDetails
          entries={ready?.entryCount ?? entryCount}
          people={ready?.peopleCount ?? peopleCount}
          receipts={ready?.receipts ?? null}
          checkingReceipts={preview.status === "loading"}
          recurring={ready?.recurring ?? 0}
          recurringSkipped={ready?.recurringSkipped ?? 0}
        />

        {deleted ? (
          <section className="space-y-1">
            <h3 className="text-xs font-semibold">{t("askedTitle")}</h3>
            <p className="text-xs text-pretty text-muted-foreground">
              {tDeleted("nobodyAsked")}
            </p>
          </section>
        ) : (
          ready && (
            <section className="space-y-1">
              <h3 className="text-xs font-semibold">{t("askedTitle")}</h3>
              <p className="text-xs text-pretty text-muted-foreground">
                {asked.length > 0
                  ? `${t("asked", {
                      count: asked.length,
                      names: new Intl.ListFormat(locale, {
                        type: "conjunction",
                      }).format(asked.map((place) => place.displayName)),
                    })} ${t("askedRest")}`
                  : t("askedNone")}
              </p>
            </section>
          )
        )}

        {problem && (
          <p role="alert" className="text-xs text-pretty text-destructive-ink">
            {problemText(problem)}
          </p>
        )}
      </div>
    </ConfirmSheet>
  );
}
