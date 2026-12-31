import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  Bell,
  Combine,
  Copy,
  Download,
  House,
  Link2,
  Link2Off,
  LogIn,
  LogOut,
  Paperclip,
  Pause,
  Pencil,
  Play,
  Plus,
  Repeat,
  RotateCcw,
  Settings2,
  Tag,
  Trash2,
  UserMinus,
  UserPen,
  UserPlus,
  type LucideIcon,
} from "lucide-react";
import { BalanciaMark } from "@/components/brand/wordmark";
import { MemberAvatar } from "@/components/entries/pills";
import { cn } from "@/lib/utils";
import { isRemoval, type ActivityGlyph } from "./glyph";

const ICONS: Record<ActivityGlyph, LucideIcon> = {
  add: Plus,
  edit: Pencil,
  category: Tag,
  receipts: Paperclip,
  delete: Trash2,
  restore: RotateCcw,
  repayment: ArrowRight,
  reminder: Bell,
  recurring: Repeat,
  pause: Pause,
  resume: Play,
  addPerson: UserPlus,
  join: LogIn,
  leave: LogOut,
  removePerson: UserMinus,
  editPerson: UserPen,
  merge: Combine,
  link: Link2,
  unlink: Link2Off,
  group: House,
  groupSettings: Settings2,
  archive: Archive,
  unarchive: ArchiveRestore,
  copy: Copy,
  import: Download,
};

/**
 * Whoever did it, with the icon of what they did on the corner.
 *
 * The inbox draws its faces this way too (`inbox-rows.tsx`), but there an
 * expense that was added wears no badge, since it is the ordinary case among
 * notifications. Here every line wears one: a history is read down its left
 * edge, and a face without a badge would be one more thing to work out.
 *
 * The badge is ringed in the colour of what the face sits on, so that it reads
 * as cut out of it: the page below `lg`, the day's card from there up. A
 * removal is red. All of it is hidden from a screen reader, which is told the
 * same in the line's sentence.
 */
export function ActivityFace({
  person,
  glyph,
}: {
  /** Who did it; null for what Balancia did by itself, which has its mark. */
  person: { name: string; hueKey?: string; you: boolean } | null;
  glyph: ActivityGlyph;
}) {
  const Icon = ICONS[glyph];
  return (
    <span aria-hidden="true" className="relative size-10 shrink-0 lg:size-8">
      {person ? (
        <MemberAvatar
          name={person.name}
          hueKey={person.hueKey}
          selected={person.you}
          className="size-full *:text-sm lg:*:text-xs"
        />
      ) : (
        <span className="flex size-full items-center justify-center rounded-full bg-accent">
          <BalanciaMark className="size-5 lg:size-4" />
        </span>
      )}
      <span
        data-glyph={glyph}
        className={cn(
          "absolute -right-1.5 -bottom-1 flex size-5 items-center justify-center rounded-full text-foreground ring-2 ring-background lg:size-[17px] lg:ring-card",
          isRemoval(glyph)
            ? "bg-[color-mix(in_oklch,var(--destructive),var(--background)_45%)]"
            : "bg-[color-mix(in_oklch,var(--accent),var(--foreground)_12%)]",
        )}
      >
        <Icon className="size-3 lg:size-2.5" strokeWidth={2.4} />
      </span>
    </span>
  );
}
