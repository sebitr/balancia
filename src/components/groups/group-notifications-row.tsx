"use client";

import { useId, useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Bell } from "lucide-react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { SettingsFactRow } from "@/components/settings/settings-row";
import { setGroupMutedAction } from "@/modules/notifications/actions";

/**
 * Whether this group may reach the reader, from inside the group.
 *
 * The same switch the account's notifications list has for every group, and
 * the same way round: on means it can still speak. It is here because a group
 * that has become too much is quietened by somebody standing in it.
 *
 * It says nothing when it works. A refusal puts it back and is spoken.
 */
export function GroupNotificationsRow({
  groupId,
  muted,
}: {
  groupId: string;
  muted: boolean;
}) {
  const t = useTranslations("settingsPage");
  const tNotifications = useTranslations("notificationSettings");
  const id = useId();
  const [audible, setAudible] = useState(!muted);
  const [pending, startTransition] = useTransition();

  const toggle = (next: boolean) => {
    setAudible(next);
    startTransition(async () => {
      const result = await setGroupMutedAction(groupId, !next);
      if (!result.ok) {
        setAudible(!next);
        toast.error(result.error ?? tNotifications("saveFailed"));
      }
    });
  };

  return (
    <SettingsFactRow
      icon={Bell}
      label={t("notifications")}
      htmlFor={id}
      trailing={
        <Switch
          id={id}
          size="lg"
          checked={audible}
          disabled={pending}
          onCheckedChange={toggle}
        />
      }
    />
  );
}
