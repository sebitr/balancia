"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  Braces,
  Download,
  Sheet as SheetIcon,
  Table,
  Upload,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import { SettingsRows } from "@/components/settings/settings-card";
import {
  SettingsButtonRow,
  SettingsDownloadRow,
  SettingsLinkRow,
} from "@/components/settings/settings-row";

/**
 * Taking the group's data out, and bringing it back.
 *
 * One row on the settings and the choice in a panel, because choosing a format
 * is the moment the difference between them matters: each says what is in the
 * file, and JSON — the one to keep rather than the one to open — says so.
 *
 * The files are plain anchors with `download`. Each is built by a route
 * handler, so the browser fetches it the way it fetches any other link and the
 * toast is only there to say the request left.
 *
 * The way back sits in the same panel. Somebody who kept a JSON export looks
 * for the restore where they made the backup. It is shown only to someone who
 * could import into this group now, and without it the row is just Export.
 */
interface Format {
  readonly format: "csv" | "xlsx" | "json";
  readonly icon: LucideIcon;
  readonly label: string;
  readonly description: string;
  readonly pill?: string;
}

export function ExportSetting({
  groupId,
  canImport,
}: {
  groupId: string;
  canImport: boolean;
}) {
  const t = useTranslations("settingsPage");
  const [open, setOpen] = useState(false);
  const label = canImport ? t("exportOrImport") : t("export");

  const formats: Format[] = [
    {
      format: "csv",
      icon: Table,
      label: t("csv"),
      description: t("csvSub"),
    },
    {
      format: "xlsx",
      icon: SheetIcon,
      label: t("excel"),
      description: t("excelSub"),
    },
    {
      format: "json",
      icon: Braces,
      label: t("json"),
      description: t("jsonSub"),
      pill: t("jsonPill"),
    },
  ];

  return (
    <>
      <SettingsButtonRow
        icon={Download}
        label={label}
        chevron
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      />

      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          desk="md"
          className="gap-0 overflow-y-auto rounded-t-3xl bg-card pb-[max(0.5rem,env(safe-area-inset-bottom))] text-card-foreground"
        >
          <SheetTitle className="px-4 pt-5 pr-14 pb-2 text-lg font-semibold">
            {label}
          </SheetTitle>
          <SettingsRows>
            {formats.map((entry) => (
              <SettingsDownloadRow
                key={entry.format}
                href={`/api/groups/${groupId}/export?format=${entry.format}`}
                icon={entry.icon}
                label={entry.label}
                description={entry.description}
                badge={
                  entry.pill && (
                    <Badge variant="ghost" className="bg-muted px-1.5">
                      {entry.pill}
                    </Badge>
                  )
                }
                onClick={() =>
                  toast.success(t("exportStarted", { format: entry.label }))
                }
              />
            ))}
          </SettingsRows>
          <p className="px-4 pt-1 pb-3.5 text-xs text-pretty text-muted-foreground">
            {t("exportNote")}
          </p>
          {canImport && (
            <div className="border-t border-border">
              <SettingsLinkRow
                href={`/groups/${groupId}/import`}
                icon={Upload}
                label={t("import")}
              />
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}
