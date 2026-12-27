"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { setSharesLiveEntriesAction } from "@/modules/profile/actions";
import { SettingsCard } from "./settings-card";
import { SettingsControlRow } from "./settings-row";

/**
 * Whether the groups see an entry while this person is still writing it.
 *
 * Off hides what they type and nothing else: they still see the others, who
 * have a switch of their own. Silent, like every switch in settings; a
 * refusal puts it back and is spoken.
 */
export function LiveSharingSwitch({ initialOn }: { initialOn: boolean }) {
  const t = useTranslations("userSettings");
  const [on, setOn] = useState(initialOn);
  const [isPending, startTransition] = useTransition();

  return (
    <SettingsCard>
      <SettingsControlRow
        htmlFor="live-sharing"
        label={t("shareTyping")}
        description={t("shareTypingHelp")}
        control={
          <Switch
            id="live-sharing"
            size="lg"
            checked={on}
            disabled={isPending}
            onCheckedChange={(next) => {
              setOn(next);
              startTransition(async () => {
                const result = await setSharesLiveEntriesAction(next);
                if (!result.ok) {
                  setOn(!next);
                  toast.error(result.error ?? t("surfaceFailed"));
                }
              });
            }}
          />
        }
      />
    </SettingsCard>
  );
}
