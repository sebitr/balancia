"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";
import { SettingsControlRow } from "@/components/settings/settings-row";
import { savePreferencesAction } from "@/modules/notifications/actions";
import type { NotificationPreferencesInput } from "@/modules/notifications/types";

/**
 * The switches that decide what raises a notification at all.
 *
 * They govern the inbox as well as push: turning one off means Balancia does
 * not tell you about that kind of event, rather than telling you quietly.
 *
 * The last one, below the rule, is different in kind: what is raised stays as
 * it is, and it says whether what waits unread is emailed as well. It is one
 * switch and not one per category, because only what asks something of the
 * reader is ever emailed. Where the server cannot send email it is not given
 * (`getOfferedPreferences`) and not drawn: a switch that does nothing would be
 * a promise. Onboarding's sheet does not offer it either.
 *
 * The six categories are on screen at once, with no "advanced" disclosure hiding the
 * last two. There are six of them; a disclosure would cost a tap to reveal
 * what a single glance can already take in, and the ones people actually want
 * to turn off — reminders, repeating expenses — are exactly the ones that
 * would end up behind it.
 *
 * Nothing is announced. A switch that moved under the finger and stayed moved
 * has already said it was saved, and the way back is the same switch — so a
 * toast offering Undo would be a second, slower copy of the control the reader
 * is still touching, laid over the rows it is describing. What a failure
 * cannot say for itself still gets said: the switch goes back and the error
 * arrives as a toast.
 */

/**
 * In the order somebody meets them: what other people do to your money first,
 * then what the system does on its own.
 */
const CATEGORIES = [
  { key: "expenses", label: "expenses", help: "expensesHelp" },
  { key: "settlements", label: "settlements", help: "settlementsHelp" },
  { key: "comments", label: "comments", help: "commentsHelp" },
  { key: "reminders", label: "reminders", help: "remindersHelp" },
  { key: "recurring", label: "recurring", help: "recurringHelp" },
  { key: "imports", label: "imports", help: "importsHelp" },
] as const;

export function NotificationPreferencesForm({
  defaultValue,
}: {
  defaultValue: NotificationPreferencesInput;
}) {
  const t = useTranslations("notificationSettings");
  const [preferences, setPreferences] = useState(defaultValue);
  const [isPending, startTransition] = useTransition();

  const toggle = (key: keyof NotificationPreferencesInput, value: boolean) => {
    const next = { ...preferences, [key]: value };
    // Optimistic: the switch should move under the finger, and a failure puts
    // it back rather than leaving it lying about the saved state.
    setPreferences(next);
    // Email goes along only when it is the switch that was pressed: this tab
    // may be older than the moment it was turned off somewhere else.
    const { email, ...categories } = next;
    startTransition(async () => {
      const result = await savePreferencesAction(
        key === "email" ? { ...categories, email } : categories,
      );
      if (!result.ok) {
        setPreferences(preferences);
        toast.error(result.error ?? t("saveFailed"));
      }
    });
  };

  return (
    <div className="space-y-3.5">
      {CATEGORIES.map((category) => (
        <SettingsControlRow
          key={category.key}
          htmlFor={`notify-${category.key}`}
          label={t(category.label)}
          description={t(category.help)}
          control={
            <Switch
              id={`notify-${category.key}`}
              size="lg"
              checked={preferences[category.key]}
              disabled={isPending}
              onCheckedChange={(checked) => toggle(category.key, checked)}
            />
          }
        />
      ))}
      {preferences.email !== undefined && (
        <SettingsControlRow
          className="border-t border-border pt-3.5"
          htmlFor="notify-email"
          label={t("email")}
          description={t("emailHelp")}
          control={
            <Switch
              id="notify-email"
              size="lg"
              checked={preferences.email}
              disabled={isPending}
              onCheckedChange={(checked) => toggle("email", checked)}
            />
          }
        />
      )}
    </div>
  );
}
