import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import { SettingsCard } from "@/components/settings/settings-card";

/**
 * Frame T1: Settings → Data → Deleted groups.
 *
 * The groups the reader deleted and this server still holds, newest first,
 * each with when it went and how many days are left before it goes for good.
 * A row opens the group's earlier versions, from where any can be restored as
 * a new group (T2).
 *
 * Drawn only when there is something in it, as the recent imports on the same
 * screen are: an empty card on everybody's Data screen would be a feature
 * advertising itself to people who never deleted a group. Rendered on the
 * server with its words already resolved, like the versions list, so a test
 * can hand it any.
 */
export interface DeletedGroupRow {
  readonly id: string;
  readonly name: string;
  /** "Deleted 12 December", already in the reader's words. */
  readonly deletedOn: string;
  /** "28 days left". */
  readonly daysLeft: string;
}

export function DeletedGroupsCard({
  groups,
  words,
}: {
  groups: readonly DeletedGroupRow[];
  words: { readonly title: string; readonly help: string };
}) {
  if (groups.length === 0) return null;
  return (
    <SettingsCard
      title={words.title}
      description={words.help}
      contentClassName="px-0 pb-0"
    >
      <ul
        data-slot="deleted-groups"
        className="divide-y divide-border border-t border-border"
      >
        {groups.map((group) => (
          <li key={group.id}>
            <Link
              href={`/settings/data/deleted/${group.id}`}
              transitionTypes={PUSH}
              className="flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-muted/60"
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium">
                  {group.name}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {group.deletedOn} · {group.daysLeft}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="size-[15px] shrink-0 text-muted-foreground"
              />
            </Link>
          </li>
        ))}
      </ul>
    </SettingsCard>
  );
}
