"use client";

import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { SettingsControlRow } from "@/components/settings/settings-row";
import { setGroupSnapshotsAction } from "@/modules/snapshots/actions";

/**
 * The administrator's switch for earlier versions of groups, on by default.
 *
 * Silent, like every switch: written the moment it moves, one tap to put
 * back. A refused write goes back and is spoken. The words come from the
 * server already resolved, so the root catalogue does not carry an
 * administrator's strings to every page.
 */
export function EarlierVersionsSwitch({
  enabled,
  words,
}: {
  enabled: boolean;
  words: { label: string; help: string; offNote: string; saveFailed: string };
}) {
  const [on, setOn] = useState(enabled);
  const [isPending, startTransition] = useTransition();

  return (
    <div className="space-y-2">
      <SettingsControlRow
        htmlFor="group-snapshots"
        label={words.label}
        description={words.help}
        control={
          <Switch
            id="group-snapshots"
            size="lg"
            checked={on}
            disabled={isPending}
            onCheckedChange={(checked) => {
              setOn(checked);
              startTransition(async () => {
                const result = await setGroupSnapshotsAction(checked);
                if (!result.ok) {
                  setOn(!checked);
                  toast.error(result.error ?? words.saveFailed);
                }
              });
            }}
          />
        }
      />
      <p className="text-xs text-pretty text-muted-foreground">
        {words.offNote}
      </p>
    </div>
  );
}
