"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  CopyButton,
  ShareButton,
  useCanShare,
} from "@/components/groups/invite-link-controls";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import { createJoinLinkAction } from "@/modules/join/actions";
import { remainingFor } from "@/modules/join/expiry";
import { cn } from "@/lib/utils";

export interface GroupLink {
  readonly status: "active" | "expired" | "revoked";
  /** Null when the sealed copy could not be opened. */
  readonly url: string | null;
  readonly expiresAt: string | null;
}

/**
 * The group's invite link as one row of the People screen: whether it works,
 * and the one thing to do with it.
 *
 * Settings has everything else (`InviteLinkSetting`), where the link's lifetime is
 * changed and the link is turned off. Here it answers the question a list of
 * people who are not in yet raises, which is only ever "how do I get them in":
 * share the link that works, or make one when none does. Nothing in it takes
 * the accent, which on this screen belongs to Remind.
 */
export function GroupLinkRow({
  groupId,
  groupName,
  link,
  everyoneIsIn,
  now,
  className,
}: {
  groupId: string;
  groupName: string;
  /** Null when the group has never had a link. */
  link: GroupLink | null;
  everyoneIsIn: boolean;
  /** When the server rendered this, so both sides count the same days. */
  now: string;
  className?: string;
}) {
  const t = useTranslations("inviteLink");
  const router = useRouter();
  const canShare = useCanShare();
  const [pending, setPending] = useState(false);
  const url = link?.status === "active" ? link.url : null;

  const onCreate = async () => {
    setPending(true);
    try {
      const result = await createJoinLinkAction(groupId, new FormData());
      if (!result.ok) {
        toast.error(result.error ?? t("createFailed"));
        return;
      }
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  return (
    <div
      className={cn(
        "flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:gap-4 lg:pl-5",
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-sm font-medium">
          {!link
            ? t("none")
            : link.status === "expired"
              ? t("rowExpired")
              : link.status === "revoked"
                ? t("rowRevoked")
                : url === null
                  ? t("heading")
                  : t("rowLive", liveFor(link.expiresAt, now))}
        </p>
        <p className="text-xs text-pretty text-muted-foreground">
          {link?.status === "active" && url === null
            ? t("unreadable")
            : t(everyoneIsIn ? "rowAllHere" : "rowWaiting")}
        </p>
      </div>
      {url === null ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 lg:h-9"
          disabled={pending}
          onClick={() => void onCreate()}
        >
          <BusyLabel busy={pending}>{t("createNew")}</BusyLabel>
        </Button>
      ) : (
        <div className="flex gap-2">
          {canShare !== false && (
            <ShareButton
              url={url}
              groupName={groupName}
              variant="secondary"
              className="h-11 flex-1 lg:h-9 lg:flex-none"
            />
          )}
          <CopyButton
            url={url}
            label={t("copyTheLink")}
            className="h-11 flex-1 lg:h-9 lg:flex-none"
          />
        </div>
      )}
    </div>
  );
}

/** How long the link has left, as the row's message takes it. */
function liveFor(
  expiresAt: string | null,
  now: string,
): { unit: "days" | "hours" | "never"; count: number } {
  const left = remainingFor(
    expiresAt === null ? null : new Date(expiresAt),
    new Date(now),
  );
  return left.kind === "days" || left.kind === "hours"
    ? { unit: left.kind, count: left.count }
    : { unit: "never", count: 0 };
}
