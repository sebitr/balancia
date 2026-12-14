"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { CopyVersionSheet } from "./copy-version-sheet";

/**
 * Frame S2's one action, for the owner: opens the S3 sheet. A fresh sheet
 * each time it opens, so what comes back is asked of the server again rather
 * than remembered from an earlier look.
 */
export function MakeCopyButton(props: {
  groupId: string;
  versionId: string;
  groupName: string;
  coversDay: string;
  entryCount: number;
  peopleCount: number;
}) {
  const t = useTranslations("earlierVersions");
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
        {t("makeCopy")}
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
