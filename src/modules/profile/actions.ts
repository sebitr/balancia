"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { actionError, runAction, type ActionResult } from "@/lib/actions";
import { getCurrentUser } from "@/lib/security/actor";
import {
  saveUserAccentColor,
  saveUserFavoriteCurrencies,
  saveUserFormatPreferences,
  saveUserName,
  saveUserPreferredCurrency,
} from "@/modules/auth/service";
import { isSupportedCurrency } from "@/modules/currencies/iso-4217";
import {
  writeAccentCookie,
  writeFormatCookies,
  writeSurfaceCookies,
} from "@/i18n/cookie";
import { isDateFormat, isNumberFormat } from "@/i18n/format";
import { setSharesLiveEntries } from "@/modules/live/entries";
import { isAccentColor } from "@/modules/profile/accent";
import {
  isDarkSurface,
  type SurfacePreferences,
} from "@/modules/profile/surface";

/**
 * Account preferences that are not authentication.
 *
 * The currency here is a display choice and nothing else: it decides what the
 * home screen totals in, and never touches a stored amount or a frozen rate.
 */
export async function setPreferredCurrencyAction(
  currency: string,
): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) return actionError(t("signedInRequired"));

  // Empty clears the choice; anything else has to be a currency we know.
  const value = currency.trim().toUpperCase();
  if (value !== "" && !isSupportedCurrency(value)) {
    return actionError(t("unknownCurrency"));
  }

  return runAction("setPreferredCurrency", async () => {
    await saveUserPreferredCurrency(user.userId, value === "" ? null : value);
    revalidatePath("/dashboard");
  });
}

/**
 * The currencies starred in the picker.
 *
 * Fire-and-forget from the client's point of view: the star has already
 * flipped on screen by the time this runs, and a failure leaves the reader
 * with a list that is right for this session and wrong on their next device.
 * That is the correct trade for a display preference — blocking a tap on a
 * round trip to remember a favourite would be worse than losing one.
 *
 * The whole list is sent rather than one code, because its order is the
 * reader's and the server has no way to reconstruct it from a toggle.
 */
export async function setFavoriteCurrenciesAction(
  favorites: readonly string[],
): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) return actionError(t("signedInRequired"));

  return runAction("setFavoriteCurrencies", async () => {
    await saveUserFavoriteCurrencies(user.userId, favorites);
  });
}

/**
 * How this reader writes dates and numbers.
 *
 * The cookie is what every subsequent render reads, exactly as it is for the
 * language; the account copy is what carries the choice to their next device.
 * `"auto"` is stored as the absence of a choice, so a reader who moves country
 * — or changes their browser's region — is followed by their new default
 * rather than pinned to the old one.
 *
 * Unlike the language, this is offered to signed-out readers too: the sign-in
 * page shows no dates, but the cookie survives into the session, and refusing
 * to remember a display preference until someone has an account would be
 * gratuitous.
 */
export async function setFormatPreferencesAction(input: {
  dateFormat: string;
  numberFormat: string;
}): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  if (!isDateFormat(input.dateFormat) || !isNumberFormat(input.numberFormat)) {
    return actionError(t("unknownFormat"));
  }

  const dateFormat = input.dateFormat === "auto" ? null : input.dateFormat;
  const numberFormat =
    input.numberFormat === "auto" ? null : input.numberFormat;

  return runAction("setFormatPreferences", async () => {
    await writeFormatCookies({ dateFormat, numberFormat });

    const user = await getCurrentUser();
    if (user) {
      await saveUserFormatPreferences(user.userId, {
        dateFormat,
        numberFormat,
      });
    }
  });
}

/**
 * The name on the account.
 *
 * Saved as it is typed, after a pause, like every other field on the settings
 * screens — so the bound is enforced here rather than trusted from a
 * `maxLength` the field happens to carry. An empty name is refused instead of
 * stored: every screen that draws a person falls back to an initial taken from
 * this string, and a blank one leaves a blank circle.
 *
 * The dashboard is revalidated because the greeting on it is this name.
 */
export async function setDisplayNameAction(
  name: string,
): Promise<ActionResult> {
  const t = await getTranslations("serverValidation");

  const user = await getCurrentUser();
  if (!user) {
    const tErrors = await getTranslations("serverErrors");
    return actionError(tErrors("signedInRequired"));
  }

  const value = name.trim();
  if (value.length === 0) return actionError(t("name"));
  if (value.length > 120) return actionError(t("nameTooLong"));

  return runAction("setDisplayName", async () => {
    await saveUserName(user.userId, value);
    revalidatePath("/dashboard");
    revalidatePath("/settings");
  });
}

/**
 * Which colour the app paints what is chosen, active or still to do.
 *
 * Written the same way the notation is, and for the same reasons: the cookie
 * is what the next render reads, the account column is what carries the choice
 * to the next device, and a signed-out reader gets the cookie alone rather
 * than being told to make an account before they may have a green app.
 *
 * Stored by name, whichever it is. Choosing the default used to clear both,
 * which is why an account made before plum became the default cannot say
 * whether it picked coral or never came here — its null now means coral
 * (`UNCHOSEN_ACCOUNT_ACCENT`). A cleared cookie means plum to a signed-out
 * reader now, and a null column means coral, so neither can stand for a
 * choice any more: the name is the only thing that says what was picked.
 */
export async function setAccentColorAction(
  accent: string,
): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  if (!isAccentColor(accent)) return actionError(t("unknownAccent"));

  return runAction("setAccentColor", async () => {
    await writeAccentCookie(accent);

    const user = await getCurrentUser();
    if (user) await saveUserAccentColor(user.userId, accent);
  });
}

/**
 * Which of the two dark palettes to light the page with.
 *
 * A cookie only, signed in or not: this belongs to the device, not the
 * account (see `modules/profile/surface.ts`). Only the field given is
 * written, which is what the shape of the argument leaves room for.
 */
export async function setSurfaceAction(
  choice: Partial<Record<keyof SurfacePreferences, string>>,
): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  const known = choice.dark === undefined || isDarkSurface(choice.dark);
  if (!known) return actionError(t("unknownSurface"));

  return runAction("setSurface", async () => {
    await writeSurfaceCookies(choice as Partial<SurfacePreferences>);
  });
}

/** Whether this person's groups see an entry while they are writing it. */
export async function setSharesLiveEntriesAction(
  on: boolean,
): Promise<ActionResult> {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) return actionError(t("signedInRequired"));

  return runAction("setSharesLiveEntries", async () => {
    await setSharesLiveEntries(user.userId, on === true);
    // A group visited before is told of the choice by its layout.
    revalidatePath("/groups/[groupId]", "layout");
  });
}
