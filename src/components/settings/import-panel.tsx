"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Upload } from "lucide-react";
import {
  GroupSelect,
  type GroupChoice,
} from "@/components/settings/group-select";

/**
 * Bringing expenses in, from the account's screen rather than the group's.
 *
 * The group is asked for here because an import writes into one, and an
 * account with several was sent to whichever came first without being told.
 */
export function ImportPanel({ groups }: { groups: readonly GroupChoice[] }) {
  const t = useTranslations("userSettings");
  const [groupId, setGroupId] = useState(groups[0]?.id ?? "");

  if (groups.length === 0) {
    return <p className="text-xs text-muted-foreground">{t("noGroups")}</p>;
  }

  return (
    <div className="space-y-3.5">
      <GroupSelect
        id="import-group"
        label={t("importGroup")}
        groups={groups}
        value={groupId}
        onChange={setGroupId}
      />
      <Link
        href={`/groups/${groupId}/import`}
        className="tap-target flex h-10 w-full items-center justify-center gap-1.5 rounded-xl border border-input px-4 text-sm font-semibold transition-colors hover:bg-wash-2 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none lg:w-fit"
      >
        <Upload aria-hidden="true" className="size-4" />
        {t("importAction")}
      </Link>
    </div>
  );
}
