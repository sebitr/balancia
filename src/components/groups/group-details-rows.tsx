"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ChevronRight, Globe } from "lucide-react";
import { toast } from "sonner";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { SettingsRows } from "@/components/settings/settings-card";
import { SettingsButtonRow } from "@/components/settings/settings-row";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { toastUndoable } from "@/components/ui/sonner";
import { useAutosave } from "@/components/ui/use-autosave";
import { GroupIconPicker } from "@/components/groups/group-icon-picker";
import { GroupIconTile } from "@/components/groups/group-icon";
import { TimezoneSelect } from "@/components/groups/timezone-select";
import { updateGroupAction } from "@/modules/groups/actions";
import {
  DEFAULT_GROUP_ICON_COLOR,
  type GroupIcon,
  type GroupIconColor,
} from "@/modules/groups/icons";

/** Everything on this screen that a save writes back. */
interface Draft {
  readonly name: string;
  readonly description: string;
  readonly icon: GroupIcon | null;
  readonly color: GroupIconColor;
  readonly timezone: string;
}

function same(a: Draft, b: Draft): boolean {
  return (
    a.name === b.name &&
    a.description === b.description &&
    a.icon === b.icon &&
    a.color === b.color &&
    a.timezone === b.timezone
  );
}

/** What `updateGroupAction` reads, which is every field on every write. */
function formDataFor(draft: Draft): FormData {
  const data = new FormData();
  data.set("name", draft.name);
  data.set("description", draft.description);
  // Silence would leave the stored icon alone, so this always says.
  data.set("icon", draft.icon ?? "");
  data.set("iconColor", draft.color);
  data.set("timezone", draft.timezone);
  return data;
}

/**
 * What the group calls itself, and the zone it keeps its days in.
 *
 * Two rows. The first is the group as its members see it, its tile and its
 * name, and opens the panel where both are changed, with the description that
 * goes with them. The second is the timezone, whose picker says what it
 * decides. `link` and `children` are the rows drawn between and after: one
 * card, in the order its reader wants it.
 *
 * Both rows are one draft, and have to be: every write sends every field, so
 * two drafts side by side would each put back what the other had changed.
 *
 * Nothing here is saved by pressing anything. The panel's fields are one
 * decision and are held until it closes; the timezone goes as it is chosen.
 * One toast, named for this group, so a run of edits replaces the one already
 * on screen; its Undo restores the values as they stood before the run began.
 *
 * A group cannot be without a name: the server would refuse it, and the group
 * list would have nothing left to show. The panel says so while the field is
 * empty, and closing it like that puts the stored name back, so that the row
 * never shows a group called nothing and the rest of what was changed is kept.
 */
export function GroupDetailsRows({
  groupId,
  name,
  description,
  icon,
  color,
  timezone,
  link,
  children,
}: {
  groupId: string;
  name: string;
  description?: string | null;
  icon: GroupIcon | null;
  color: GroupIconColor | null;
  timezone: string;
  /** Drawn between the group's name and its timezone. */
  link?: ReactNode;
  children?: ReactNode;
}) {
  const router = useRouter();
  const t = useTranslations("groupSettings");
  const tCommon = useTranslations("common");
  const descriptionId = useId();

  // A group with no accent still has to hand the picker one to start from, so
  // the fallback is applied on the way in rather than at every use.
  const stored: Draft = {
    name,
    description: description ?? "",
    icon,
    color: color ?? DEFAULT_GROUP_ICON_COLOR,
    timezone,
  };

  const [open, setOpen] = useState(false);
  /** The last name the server took, for a panel closed on an empty one. */
  const savedName = useRef(name);

  const { draft, edit, flush } = useAutosave<Draft>({
    initial: stored,
    same,
    ready: (next) => next.name.trim() !== "",
    write: async (next) => {
      // Out of reach is refused too: the rows must not go on showing it.
      const result = await updateGroupAction(groupId, formDataFor(next)).catch(
        () => ({ ok: false as const, error: undefined }),
      );
      if (!result.ok) {
        toast.error(result.error ?? t("failed"));
        return false;
      }
      savedName.current = next.name;
      return true;
    },
    announce: (undo) =>
      toastUndoable(
        t("saved"),
        { label: tCommon("undo"), onUndo: undo },
        // One toast for this group's settings, replaced rather than repeated.
        { id: `group-settings-${groupId}` },
      ),
    // A row shows what a thing is set to, not what somebody tried to set.
    revert: true,
    // The header, the group list and the nav were all drawn by the server with
    // the old name on them.
    settled: () => router.refresh(),
  });

  const nameMissing = draft.name.trim() === "";

  const close = () => {
    setOpen(false);
    if (nameMissing) edit({ name: savedName.current }, "held");
    flush();
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="flex w-full items-center gap-3.5 px-4 py-3.5 text-left transition-colors hover:bg-wash-1 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
      >
        <GroupIconTile
          icon={draft.icon}
          color={draft.color}
          name={draft.name}
          className="size-11 rounded-lg bg-wash-2 text-muted-foreground"
          iconClassName="size-[22px]"
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium">
            {draft.name}
          </span>
          <span className="block text-xs text-pretty text-muted-foreground">
            {t("editHint")}
          </span>
        </span>
        <ChevronRight
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground"
        />
      </button>

      <div className="border-t border-border">
        <SettingsRows>
          {link}
          {/* In a box of its own: an open popover puts the marks that keep the
              keyboard inside it on either side of its trigger, and each would
              be ruled off as a row. */}
          <div>
            <TimezoneSelect
              value={draft.timezone}
              onValueChange={(zone) => edit({ timezone: zone }, "chosen")}
              hint={t("timezoneHelp")}
              trigger={(selected) => (
                <SettingsButtonRow
                  icon={Globe}
                  label={t("timezone")}
                  summary={selected.label}
                  chevron
                />
              )}
            />
          </div>
          {children}
        </SettingsRows>
      </div>

      <Sheet
        open={open}
        onOpenChange={(next) => (next ? setOpen(true) : close())}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          // Content-height, unlike the create sheet: this is one short view
          // rather than a form with a picker behind it.
          desk="md"
          className="gap-0 overflow-hidden rounded-t-3xl bg-card text-card-foreground max-lg:max-h-[calc(100dvh-48px-env(safe-area-inset-top))]"
        >
          <GroupIconPicker
            title={t("details")}
            error={nameMissing ? t("nameRequired") : undefined}
            name={draft.name}
            onName={(value) => edit({ name: value }, "held")}
            icon={draft.icon}
            color={draft.color}
            onIcon={(chosen) => edit({ icon: chosen }, "held")}
            onColor={(chosen) => edit({ color: chosen }, "held")}
            onBack={close}
          >
            <div className="space-y-2">
              <Label htmlFor={descriptionId} className="gap-1.5">
                {t("description")}
                <span className="font-normal text-muted-foreground">
                  {tCommon("optional")}
                </span>
              </Label>
              <Textarea
                id={descriptionId}
                value={draft.description}
                onChange={(event) =>
                  edit({ description: event.target.value }, "held")
                }
                rows={2}
                maxLength={2000}
                placeholder={t("descriptionPlaceholder")}
                className="min-h-14"
              />
            </div>
          </GroupIconPicker>
        </SheetContent>
      </Sheet>
    </>
  );
}
