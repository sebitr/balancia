import "server-only";
import { z } from "zod";
import { noStore } from "@/app/api/mobile";
import type {
  CopyAnswer,
  CopyPreviewAnswer,
  CopyRefused,
} from "@/modules/snapshots/copy-request";
import { readDayView } from "@/modules/snapshots/day-view";
import type {
  DeletedGroup,
  DeletedGroupListing,
} from "@/modules/snapshots/deleted";
import type { EarlierVersion } from "@/modules/snapshots/service";

/**
 * An earlier version on the wire: the same day and the same sheet, whether the
 * group it is of still exists or was deleted.
 */

/** Who the reader is in the copy, and what to call it. */
export const copyChoicesSchema = z.object({
  you: z.string().default(""),
  name: z.string().default(""),
});

/**
 * One kept day. `day` is null when this version of the server cannot read the
 * file, and `refusal` says why; there is nothing to copy then either.
 */
export function versionAnswer(
  version: EarlierVersion | null,
  mayCopy: boolean,
): unknown {
  if (!version) return noStore({ error: "Not found." }, { status: 404 });
  const view = readDayView(version.content);
  const { id, coversDay, takenAt, entryCount } = version;
  return {
    version: {
      id,
      coversDay,
      takenAt: takenAt.toISOString(),
      entryCount,
      canCopy: mayCopy && view.ok,
      day: view.ok ? { ...view, ok: undefined } : null,
      refusal: view.ok ? null : view.code,
    },
  };
}

/** The code alone: the client has the sentence, as the web's sheet does. */
function copyRefusal({ code }: CopyRefused): Response {
  return noStore({ code }, { status: code === "gone" ? 404 : 422 });
}

export function copyPreviewAnswer(preview: CopyPreviewAnswer): unknown {
  return preview.ok
    ? { preview: { ...preview, ok: undefined } }
    : copyRefusal(preview);
}

export function copyMadeAnswer(made: CopyAnswer): unknown {
  return made.ok
    ? { groupId: made.groupId, asked: made.asked }
    : copyRefusal(made);
}

/**
 * A deleted group as its owner is shown it. Field by field: which place in it
 * was theirs is the server's to know and is not sent.
 */
export function serializeDeletedGroup(
  group: DeletedGroup | DeletedGroupListing,
  versions: number,
) {
  return {
    id: group.id,
    name: group.name,
    timezone: group.timezone,
    deletedAt: group.deletedAt.toISOString(),
    expiresAt: group.expiresAt.toISOString(),
    daysLeft: group.daysLeft,
    versions,
  };
}
