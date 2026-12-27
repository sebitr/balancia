import { ChevronRight } from "lucide-react";
import { initialOf } from "@/components/entries/initials";
import { AccountAvatar } from "./account-avatar";
import { HubLink } from "./hub-link";

/**
 * Who you are, at the top of the hub.
 *
 * A card rather than a row because it is not one of a set — the groups below
 * are lists of destinations, and this is the account they all belong to. It is
 * also the only row on the hub whose summary is the reader's own address,
 * which is the fastest way to answer "am I signed in as the right person" on a
 * phone somebody else has also used.
 *
 * In the desk's menu it is a row like the others, taller by the avatar, and
 * says the name alone: the address is in the surface's header above it.
 */
export function IdentityCard({
  name,
  email,
  photoVersion,
}: {
  name: string;
  email: string;
  /** When the photo last changed; null for an account showing its initial. */
  photoVersion: Date | null;
}) {
  return (
    <HubLink
      href="/settings/account"
      className="flex shrink-0 items-center gap-3 rounded-xl bg-card p-4 text-card-foreground ring-1 ring-foreground/10 transition-colors hover:bg-wash-1 focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none in-data-[slot=settings-menu]:min-h-13 in-data-[slot=settings-menu]:bg-transparent in-data-[slot=settings-menu]:px-3 in-data-[slot=settings-menu]:py-2 in-data-[slot=settings-menu]:ring-0 in-data-[slot=settings-menu]:focus-visible:ring-3 in-data-[slot=settings-menu]:focus-visible:ring-inset"
      // Lit as the hub's rows are, from `lg` up, when the account is the
      // screen beside the pane — see `SettingsLinkRow`.
      currentClassName="bg-wash-3 hover:bg-wash-3"
    >
      <AccountAvatar
        initial={initialOf(name)}
        version={photoVersion}
        className="size-11.5 in-data-[slot=settings-menu]:size-8"
        letterClassName="text-base in-data-[slot=settings-menu]:text-xs"
      />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-base font-semibold tracking-tight in-data-[slot=settings-menu]:text-sm">
          {name}
        </span>
        <span className="block truncate text-xs text-muted-foreground in-data-[slot=settings-menu]:hidden">
          {email}
        </span>
      </span>
      <ChevronRight
        aria-hidden="true"
        className="size-4.5 shrink-0 text-muted-foreground in-data-[slot=settings-menu]:hidden"
      />
    </HubLink>
  );
}
