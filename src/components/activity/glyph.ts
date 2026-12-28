import type { ActivityEntry } from "@/modules/activity/service";
import {
  editedFields,
  joinedBy,
  leftByThemselves,
  phraseKey,
} from "./describe";

/**
 * What kind of act an event was, for the icon on its line.
 *
 * One name per act rather than per action id, for the reason the wording has:
 * an id covers several acts. Kept apart from the pictures so that the choice
 * can be read, and tested, without drawing anything; `activity-face.tsx` has
 * the pictures, and the iPhone app has its own for the same names.
 */
export type ActivityGlyph =
  | "add"
  | "edit"
  | "category"
  | "receipts"
  | "delete"
  | "restore"
  | "repayment"
  | "reminder"
  | "recurring"
  | "pause"
  | "resume"
  | "addPerson"
  | "join"
  | "leave"
  | "removePerson"
  | "editPerson"
  | "merge"
  | "link"
  | "unlink"
  | "group"
  | "groupSettings"
  | "archive"
  | "unarchive"
  | "copy"
  | "import";

/** By phrase (`phraseKey`), which already tells apart what one id covers. */
const BY_PHRASE: Readonly<Record<string, ActivityGlyph>> = {
  "expense.created": "add",
  "expense.updated": "edit",
  "expense.deleted": "delete",
  "expense.restored": "restore",
  "income.created": "add",
  "income.updated": "edit",
  "income.deleted": "delete",
  "income.restored": "restore",
  "income.generated": "recurring",
  "settlement.created": "repayment",
  "settlement.updated": "edit",
  "settlement.deleted": "delete",
  "settlement.restored": "restore",
  "recurring.created": "recurring",
  "recurring.updated": "edit",
  "recurring.deleted": "delete",
  "recurring.restored": "restore",
  "recurring.generated": "recurring",
  "recurring.paused": "pause",
  "recurring.resumed": "resume",
  "member.added": "addPerson",
  "member.removed": "removePerson",
  "member.role_changed": "editPerson",
  "participant.created": "addPerson",
  "participant.updated": "editPerson",
  "participant.payouts_updated": "editPerson",
  "participant.removed": "removePerson",
  "participant.restored": "restore",
  "participant.merged": "merge",
  "participant.merge_undone": "restore",
  "guest_link.created": "link",
  "guest_link.redeemed": "link",
  "guest_link.revoked": "unlink",
  "group.created": "group",
  "group.updated": "groupSettings",
  "group.archived": "archive",
  "group.unarchived": "unarchive",
  "group.copied": "copy",
  "reminder.sent": "reminder",
  "import.completed": "import",
};

export function glyphOf(entry: ActivityEntry): ActivityGlyph {
  if (leftByThemselves(entry)) return "leave";
  // Both ways a join is written: with an account, and as a guest whose link
  // was minted behind the scenes.
  if (joinedBy(entry) !== null) return "join";
  if (
    entry.action === "guest_link.created" &&
    entry.metadata?.via === "join_link"
  ) {
    return "join";
  }
  // A change of type is an edit to whoever made it, whatever the log wrote.
  if (entry.replaces) return "edit";

  const fields = editedFields(entry);
  if (fields.length === 1) {
    if (fields[0] === "category") return "category";
    if (fields[0] === "receipts") return "receipts";
  }
  // An action a newer version wrote still gets a badge that is not a lie:
  // something changed.
  return BY_PHRASE[phraseKey(entry)] ?? "edit";
}

/** The acts that take something away, whose badge is red. */
export function isRemoval(glyph: ActivityGlyph): boolean {
  return glyph === "delete" || glyph === "removePerson";
}
