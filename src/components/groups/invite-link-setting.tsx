"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Ban, Link2 } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import {
  CopyButton,
  ExpiryRow,
  LinkChip,
  RemainingLabel,
  ShareButton,
  useCanShare,
} from "@/components/groups/invite-link-controls";
import type { GroupLink } from "@/components/groups/group-link-row";
import { SettingsRows } from "@/components/settings/settings-card";
import {
  SettingsButtonRow,
  SettingsFactRow,
} from "@/components/settings/settings-row";
import {
  createJoinLinkAction,
  revokeJoinLinkAction,
} from "@/modules/join/actions";

/**
 * The group's invite link, where the organiser comes back to it.
 *
 * A row that says how long the link has left, which is most of what anybody
 * opens this for, and a panel with everything that can be done to it: hand it
 * over, move its end, turn it off. Revoking lives here rather than beside
 * Delete, and is not drawn in red: a revoked link is replaced by a new one in
 * a tap. The confirmation says what it does to people part-way through.
 *
 * The panel has four states: live and shareable; lapsed or revoked, where the
 * link is still shown, struck through, with one way forward; live but no
 * longer readable, which is what a link minted before the sealed copy existed
 * looks like; and never made.
 *
 * An archived group is closed to newcomers whatever its link says, and the
 * server refuses to make, move or replace one. So the row says it is closed
 * and opens nothing: it used to go on offering a link nobody could join by.
 */
export function InviteLinkSetting({
  groupId,
  groupName,
  link,
  archived,
  unclaimedCount,
  now,
}: {
  groupId: string;
  groupName: string;
  /** Null when the group has never had a link — only possible for old groups. */
  link: GroupLink | null;
  archived: boolean;
  /** People in the group with no account yet. Zero hides the cross-link. */
  unclaimedCount: number;
  /** When the server rendered this. See `ExpiryRow`. */
  now: string;
}) {
  const [open, setOpen] = useState(false);
  const t = useTranslations("inviteLink");
  const tCommon = useTranslations("common");
  const router = useRouter();
  const canShare = useCanShare();
  const [pending, setPending] = useState(false);

  const live = link?.status === "active";
  /** The live link, only when it can actually be handed to somebody. */
  const shareableUrl = live ? link.url : null;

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

  const onRevoke = async () => {
    setPending(true);
    try {
      const result = await revokeJoinLinkAction(groupId);
      if (!result.ok) {
        toast.error(result.error ?? t("revokeFailed"));
        return;
      }
      toast.success(t("revoked"));
      router.refresh();
    } finally {
      setPending(false);
    }
  };

  if (archived) {
    return (
      <SettingsFactRow
        icon={Link2}
        label={t("heading")}
        description={t("closedArchived")}
      />
    );
  }

  return (
    <>
      <SettingsButtonRow
        icon={Link2}
        label={t("heading")}
        summary={<LinkSummary link={link} now={now} />}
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
          <div className="flex items-center gap-2.5 px-4 pt-5 pr-14 pb-4">
            <SheetTitle className="text-lg font-semibold">
              {t("heading")}
            </SheetTitle>
            {link && !live && <DeadBadge status={link.status} />}
          </div>

          <div className="flex flex-col gap-3 px-4 pb-4">
            {shareableUrl ? (
              <>
                <div className="flex flex-col gap-2 lg:flex-row lg:items-center">
                  <div className="flex min-w-0 flex-1 items-center rounded-lg bg-muted">
                    <LinkChip url={shareableUrl} className="block flex-1" />
                    {canShare !== false && (
                      <CopyButton
                        url={shareableUrl}
                        variant="ghost"
                        iconOnly
                        className="tap-target mr-1 shrink-0"
                      />
                    )}
                  </div>
                  {/* With nowhere to share to, copying is the button. */}
                  {canShare === false ? (
                    <CopyButton
                      url={shareableUrl}
                      variant="default"
                      className="h-11 lg:h-9"
                    />
                  ) : (
                    <ShareButton
                      url={shareableUrl}
                      groupName={groupName}
                      className="h-11 lg:h-9"
                    />
                  )}
                </div>
                <p className="text-xs text-pretty text-muted-foreground">
                  {t("joinNote")}
                </p>
              </>
            ) : (
              <>
                {link?.url ? (
                  <LinkChip url={link.url} spent={!live} className="block" />
                ) : (
                  <p className="text-sm text-pretty text-muted-foreground">
                    {link ? t("unreadable") : t("none")}
                  </p>
                )}
                {/*
                 * One way forward, whether the link lapsed, was revoked, or
                 * simply cannot be read back. Sharing and expiry are
                 * meaningless in all three, so they are gone rather than
                 * disabled — a greyed Share invites a tap that will never do
                 * anything.
                 */}
                <Button
                  type="button"
                  className="h-11 lg:h-9"
                  onClick={() => void onCreate()}
                  disabled={pending}
                >
                  <BusyLabel busy={pending}>{t("createNew")}</BusyLabel>
                </Button>
              </>
            )}

            {unclaimedCount > 0 && (
              // Whether the link is still needed. It goes when everybody has
              // an account, which is when there is nobody left to send it to.
              <p className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
                <span className="text-pretty">
                  {t("unclaimed", { count: unclaimedCount })}
                </span>
                <Link
                  href={`/groups/${groupId}/members`}
                  className="tap-target shrink-0 font-medium text-primary-ink hover:underline"
                >
                  {t("peopleLink")}
                </Link>
              </p>
            )}
          </div>

          {live && (
            <div className="border-t border-border">
              <SettingsRows>
                {shareableUrl && (
                  // A box of its own, for the reason `GroupDetailsRows` gives.
                  <div>
                    <ExpiryRow
                      groupId={groupId}
                      label={t("expires")}
                      expiresAt={link?.expiresAt ?? null}
                      now={now}
                      disabled={pending}
                      flush
                    />
                  </div>
                )}
                <AlertDialog>
                  <AlertDialogTrigger
                    disabled={pending}
                    render={
                      <SettingsButtonRow icon={Ban} label={t("revoke")} />
                    }
                  />
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>
                        {t("revokeConfirmTitle")}
                      </AlertDialogTitle>
                      <AlertDialogDescription>
                        {t("revokeConfirmBody")}
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel disabled={pending}>
                        {tCommon("cancel")}
                      </AlertDialogCancel>
                      <Button
                        variant="destructive"
                        disabled={pending}
                        onClick={() => void onRevoke()}
                      >
                        <BusyLabel busy={pending}>{t("revoke")}</BusyLabel>
                      </Button>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </SettingsRows>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </>
  );
}

/** The row's value: how long is left, or what became of the link. */
function LinkSummary({ link, now }: { link: GroupLink | null; now: string }) {
  const t = useTranslations("inviteLink");
  if (!link) return t("noneValue");
  if (link.status === "expired") return t("statusExpired");
  if (link.status === "revoked") return t("statusRevoked");
  if (link.expiresAt === null) return t("neverExpires");
  return (
    <RemainingLabel expiresAt={link.expiresAt} now={Date.parse(now)} withVerb />
  );
}

/** Lapsed or turned off, in one word. A state, and one tap from mended. */
function DeadBadge({ status }: { status: GroupLink["status"] }) {
  const t = useTranslations("inviteLink");
  return (
    <Badge className="bg-muted text-muted-foreground">
      {t(status === "expired" ? "statusExpired" : "statusRevoked")}
    </Badge>
  );
}
