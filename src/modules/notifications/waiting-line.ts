import { emailTranslator, notificationTranslator } from "@/i18n/emails";
import type { AppLocale } from "@/i18n/locales";
import { fitText } from "@/modules/imports/limits";
import { renderNotification, type Translate } from "./render";
import type { NotificationEntry, NotificationPayload } from "./types";

/**
 * What a waiting notification says in an email: who asks, and in which group.
 *
 * Never what a reminder says or how much it is about. An inbox is kept for
 * years and read on other people's screens, and the words were typed by
 * somebody other than this server, whose name is on the envelope.
 */

/** Longer than any name somebody goes by, shorter than a message. */
const NAME_LENGTH = 60;

/**
 * A name somebody typed, made safe to stand in a sentence: one line, no
 * characters that reorder the ones around them, and no longer than a name.
 * Escaping it for the HTML is the template's job, with the whole line.
 */
function named(value: string): string {
  const flat = value
    .replace(
      /[\p{Cc}\p{Zl}\p{Zp}\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu,
      " ",
    )
    .replace(/\s+/g, " ")
    .trim();
  return fitText(flat, NAME_LENGTH);
}

function withNames(payload: NotificationPayload): NotificationPayload {
  const groupName = named(payload.groupName);
  switch (payload.kind) {
    case "invitation":
      return {
        ...payload,
        groupName,
        seatName: named(payload.seatName),
        ...(payload.copyOf
          ? {
              copyOf: {
                name: named(payload.copyOf.name),
                asOf: payload.copyOf.asOf,
              },
            }
          : {}),
      };
    case "merge":
      return {
        ...payload,
        groupName,
        keptName: named(payload.keptName),
        mergedName: named(payload.mergedName),
      };
    default:
      return { ...payload, groupName };
  }
}

export function waitingLine(
  entry: NotificationEntry,
  locale: AppLocale,
): string {
  const payload = withNames(entry.payload);
  const actorLabel = named(entry.actorLabel ?? "") || null;
  const t = notificationTranslator(locale);
  const tEmail = emailTranslator(locale);
  const actor = actorLabel ?? t("someone");

  if (payload.kind === "reminder") {
    return tEmail("waiting.reminder", { actor, group: payload.groupName });
  }
  // The push says this under the group's name as its title. A line has none.
  if (payload.kind === "merge" && entry.type === "merge.confirm_requested") {
    return tEmail("waiting.mergeConfirm", {
      actor,
      from: payload.mergedName,
      group: payload.groupName,
    });
  }
  // The rest name the group already, and carry no amount: the push's words.
  return renderNotification(
    { ...entry, actorLabel, payload },
    t as Translate,
    locale,
  ).sentence;
}
