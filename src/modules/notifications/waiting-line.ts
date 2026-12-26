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
 * Characters that draw nothing: the ones that reverse the text around them,
 * zero-width spaces, blank letters. Not the variation selectors and tags that
 * are part of an emoji, nor a joiner standing between two characters, where it
 * makes one emoji of several or spells a Persian name.
 */
const INVISIBLE =
  /(?![\u200c\u200d\ufe00-\ufe0f\u{e0020}-\u{e007f}])\p{Default_Ignorable_Code_Point}|(?<![\p{L}\p{M}\p{Extended_Pictographic}\p{Emoji_Modifier}])[\u200c\u200d]|[\u200c\u200d](?![\p{L}\p{M}\p{Extended_Pictographic}])/gu;

/** Something to see: a name without it would leave a hole in the sentence. */
const VISIBLE = /[^\s\p{Default_Ignorable_Code_Point}]/u;

/**
 * A name somebody typed, made safe to stand in a sentence: one line, nothing
 * invisible in it, and no longer than a name. Empty when nothing of it shows.
 * Escaping it for the HTML is the template's job, with the whole line.
 */
function named(value: string): string {
  const flat = value
    .replace(INVISIBLE, "")
    .replace(/[\p{Cc}\s]+/gu, " ")
    .trim();
  return VISIBLE.test(flat) ? fitText(flat, NAME_LENGTH) : "";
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
  // The push names the entry, whose description somebody typed.
  if (payload.kind === "comment") {
    return tEmail(
      entry.type === "comment.replied"
        ? "waiting.commentReplied"
        : "waiting.commentMentioned",
      { actor, group: payload.groupName },
    );
  }
  // The rest name the group already, and carry no amount: the push's words.
  return renderNotification(
    { ...entry, actorLabel, payload },
    t as Translate,
    locale,
  ).sentence;
}
