"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Ban } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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
import {
  CopyButton,
  ExpiryRow,
  LinkChip,
  ShareButton,
  useCanShare,
} from "@/components/groups/invite-link-controls";
import {
  createJoinLinkAction,
  revokeJoinLinkAction,
} from "@/modules/join/actions";
import { cn } from "@/lib/utils";

/**
 * The group's invite link, where the organiser comes back to it.
 *
 * It sits second in settings, under Details, because it is the one live
 * control on this screen: everything else here describes the group, this
 * decides who else can be in it. Revoking lives here too rather than in the
 * danger zone — a revoked link is replaced by a new one in a tap, which is
 * nothing like archiving or deleting, and putting it below Delete would make
 * turning the link off a scroll past the two irreversible things.
 *
 * Four states, and they are the same card: live and shareable; lapsed or
 * revoked, where the link is still shown, struck through, with one way
 * forward; and live but no longer readable, which is what a link minted before
 * the sealed copy existed looks like.
 */
export function InviteLinkCard({
  groupId,
  groupName,
  link,
  unclaimedCount,
  now,
}: {
  groupId: string;
  groupName: string;
  /** Null when the group has never had a link — only possible for old groups. */
  link: {
    status: "active" | "expired" | "revoked";
    /** Null when the sealed copy could not be opened. */
    url: string | null;
    expiresAt: string | null;
  } | null;
  /** People in the group with no account yet. Zero hides the cross-link. */
  unclaimedCount: number;
  /** When the server rendered this. See `ExpiryRow`. */
  now: string;
}) {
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("heading")}</CardTitle>
        {/* The header's own two-column grid, which the badge opts into rather
            than the row re-inventing a flex layout on top of it. */}
        {link && (
          <CardAction className="self-center">
            <StatusBadge status={link.status} />
          </CardAction>
        )}
      </CardHeader>

      <CardContent className="@container flex flex-col gap-3.5">
        {shareableUrl ? (
          <>
            {/*
              Wide enough, the link and its buttons share a row, so the link
              takes the space the buttons leave. The query is on the card's
              own width, not the viewport: it sits in a 320px column on People
              and a wider one in group settings, and only the wider one fits.
              Below that, and below lg, the stack is what it always was.
            */}
            <div className="flex flex-col gap-3.5 lg:@min-[28rem]:flex-row lg:@min-[28rem]:items-center lg:@min-[28rem]:gap-2">
              <LinkChip
                url={shareableUrl}
                className="block min-w-0 lg:@min-[28rem]:flex-1"
              />
              <div className="flex gap-2">
                {canShare === false ? (
                  <CopyButton
                    url={shareableUrl}
                    variant="default"
                    className="flex-1 lg:@min-[28rem]:flex-none"
                  />
                ) : (
                  <>
                    <ShareButton
                      url={shareableUrl}
                      groupName={groupName}
                      className="flex-1 lg:@min-[28rem]:flex-none"
                    />
                    <CopyButton
                      url={shareableUrl}
                      className="flex-1 lg:@min-[28rem]:flex-none"
                    />
                  </>
                )}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <ExpiryRow
                groupId={groupId}
                label={t("expires")}
                expiresAt={link?.expiresAt ?? null}
                now={now}
                disabled={pending}
              />
              <p className="text-xs text-pretty text-muted-foreground">
                {link?.expiresAt ? t("expiresNote") : t("expiresNoteNever")}
              </p>
            </div>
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
             * One way forward, whether the link lapsed, was revoked, or simply
             * cannot be read back. Sharing and expiry are meaningless in all
             * three, so they are gone rather than disabled — a greyed Share
             * invites a tap that will never do anything.
             */}
            <Button
              type="button"
              className="h-10 w-full lg:@min-[28rem]:w-fit"
              onClick={() => void onCreate()}
              disabled={pending}
            >
              <BusyLabel busy={pending}>{t("createNew")}</BusyLabel>
            </Button>
          </>
        )}

        {unclaimedCount > 0 && (
          <>
            <div className="h-px bg-border" />
            {/*
              The one line that says whether the link is still needed. It goes
              when everybody has an account, which is also when this card stops
              having anything to tell the organiser.
            */}
            <div className="flex items-center justify-between gap-3">
              <span className="text-sm text-pretty text-muted-foreground">
                {t("unclaimed", { count: unclaimedCount })}
              </span>
              <Link
                href={`/groups/${groupId}/members`}
                className="shrink-0 text-sm font-medium text-primary-ink hover:underline"
              >
                {t("peopleLink")}
              </Link>
            </div>
          </>
        )}

        {live && (
          <div className={cn("flex flex-col gap-1.5", !shareableUrl && "pt-1")}>
            <AlertDialog>
              <AlertDialogTrigger
                render={
                  <Button
                    type="button"
                    variant="destructive"
                    className="h-9 w-fit"
                    disabled={pending}
                  />
                }
              >
                <Ban aria-hidden="true" />
                {t("revoke")}
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>{t("revokeConfirmTitle")}</AlertDialogTitle>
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
            <p className="text-xs text-pretty text-muted-foreground">
              {t("revokeNote")}
            </p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** Live, lapsed or turned off — said in one word, in the right colour. */
function StatusBadge({ status }: { status: "active" | "expired" | "revoked" }) {
  const t = useTranslations("inviteLink");

  if (status === "active") {
    return (
      /*
        The accent's own chip, as "Recurring" wears. An active link is a state,
        not money: green means somebody owes the reader, and a link that is
        merely switched on must not borrow it.
      */
      <Badge className="bg-accent text-accent-foreground">
        {t("statusActive")}
      </Badge>
    );
  }
  if (status === "expired") {
    return (
      <Badge className="bg-muted text-muted-foreground">
        {t("statusExpired")}
      </Badge>
    );
  }
  return <Badge variant="destructive">{t("statusRevoked")}</Badge>;
}
