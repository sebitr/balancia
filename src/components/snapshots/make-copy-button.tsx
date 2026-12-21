"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyVersionSheet, type CopySource } from "./copy-version-sheet";

/**
 * Frame S2's one action, for the owner: opens the S3 sheet. A fresh sheet
 * each time it opens, so what comes back is asked of the server again rather
 * than remembered from an earlier look.
 *
 * Over a group the reader deleted it is T2's "Restore as a new group", which
 * opens the same sheet: a copy is the only way a deleted group comes back.
 */
export function MakeCopyButton(props: {
  source: CopySource;
  versionId: string;
  groupName: string;
  coversDay: string;
  entryCount: number;
  peopleCount: number;
}) {
  const t = useTranslations("earlierVersions");
  const tRestore = useTranslations("cloudBackup.restore.copy");
  const [open, setOpen] = useState(false);
  const [opening, setOpening] = useState(0);

  return (
    <>
      <Button
        className="h-11 font-semibold"
        onClick={() => {
          setOpening((count) => count + 1);
          setOpen(true);
        }}
      >
        <Copy aria-hidden="true" className="size-4" />
        {props.source.kind === "deleted" ? tRestore("confirm") : t("makeCopy")}
      </Button>
      {opening > 0 && (
        <CopyVersionSheet
          key={opening}
          {...props}
          open={open}
          onOpenChange={setOpen}
        />
      )}
    </>
  );
}
