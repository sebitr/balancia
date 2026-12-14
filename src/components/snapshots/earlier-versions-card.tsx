import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronRight, History } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { PUSH } from "@/components/motion/transitions";
import { getDateFormatter } from "@/i18n/preferences";
import type { EarlierVersionsSummary } from "@/modules/snapshots/service";

/**
 * The way into a group's earlier versions, beside Export on the group's
 * settings (frame S1's entry, and frame S7 when there is nothing yet).
 *
 * It says what the versions are and what they are not: the server keeps
 * them, so it can read them, and the word for something only the owner can
 * open is the cloud backup's. Read-only for everybody it is drawn for; the
 * copy is made from inside a version, by an owner.
 */
export async function EarlierVersionsCard({
  groupId,
  summary,
}: {
  groupId: string;
  summary: EarlierVersionsSummary;
}) {
  const t = await getTranslations("earlierVersions");
  const dates = await getDateFormatter();

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription className="text-xs text-pretty">
          {t("settingsIntro")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2.5">
        {summary.count > 0 ? (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border">
            <li>
              <Link
                href={`/groups/${groupId}/versions`}
                transitionTypes={PUSH}
                className="flex items-center gap-2.5 px-3 py-2.5 transition-colors duration-150 hover:bg-muted/60"
              >
                <History
                  aria-hidden="true"
                  className="size-4.5 shrink-0 text-muted-foreground"
                  strokeWidth={1.5}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">
                    {t("open")}
                  </span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {summary.newest
                      ? `${t("newest", { date: dates.plain(summary.newest, "long") })} · ${t("kept", { count: summary.count })}`
                      : t("kept", { count: summary.count })}
                  </span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-[15px] shrink-0 text-muted-foreground"
                />
              </Link>
            </li>
          </ul>
        ) : (
          // Frame S7. Said plainly, with nothing to press: there is nothing
          // to open until tonight, and nothing to set.
          <div
            data-slot="earlier-versions-empty"
            className="rounded-lg border border-dashed px-3 py-3"
          >
            <p className="text-sm font-medium text-pretty">
              {summary.keeping ? t("empty") : t("offEmpty")}
            </p>
            {summary.keeping && (
              <p className="mt-0.5 text-xs text-pretty text-muted-foreground">
                {t("emptyBody")}
              </p>
            )}
          </div>
        )}
        {summary.count > 0 && !summary.keeping && (
          <p className="text-xs text-pretty text-muted-foreground">
            {t("off")}
          </p>
        )}
        <p className="text-xs text-pretty text-muted-foreground">
          {t("notBackup")}
        </p>
      </CardContent>
    </Card>
  );
}
