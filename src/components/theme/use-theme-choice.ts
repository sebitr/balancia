"use client";

import { useLayoutEffect, useRef, type RefObject } from "react";
import { useTheme } from "next-themes";
import { useModeAnimation } from "react-theme-switch-animation";
import { shouldAnimate } from "@/components/motion/input-modality";

/** The three the settings screen offers, in the order it offers them. */
export const THEME_CHOICES = ["system", "light", "dark"] as const;

export type ThemeChoice = (typeof THEME_CHOICES)[number];

export function isThemeChoice(value: string | undefined): value is ThemeChoice {
  return THEME_CHOICES.includes(value as ThemeChoice);
}

/** What a choice will actually paint, so a no-op switch can be spotted. */
function resolveChoice(
  choice: ThemeChoice,
  systemTheme: string | undefined,
): string | undefined {
  return choice === "system" ? systemTheme : choice;
}

/**
 * The theme, and a way to change it that spreads out from a button.
 *
 * `next-themes` owns the preference (storage, system tracking, the pre-paint
 * script that stops the wrong palette flashing on load). `useModeAnimation`
 * only drives the View Transition and reports the new value back through
 * `onDarkModeChange`, so the two never disagree about what "dark" means.
 *
 * The hook degrades on its own: browsers without `startViewTransition`, and
 * anyone who asked for reduced motion, get an instant switch instead. So does
 * a key, as everywhere.
 *
 * Only for a component drawn after hydration. Before the provider has read
 * storage the resolved theme is unknown, and the hook syncs `<html>` to
 * whatever it is handed: on a dark page that would strip the class and flash
 * white for a frame.
 */
export function useThemeChoice(
  /** The button it spreads from, when that is not the one given `ref`. */
  from?: RefObject<HTMLButtonElement | null>,
) {
  const { theme, systemTheme, resolvedTheme, setTheme } = useTheme();
  const isDark = resolvedTheme === "dark";
  const active: ThemeChoice = isThemeChoice(theme) ? theme : "system";

  /**
   * The choice the running animation belongs to.
   *
   * The hook deals in a boolean, so left to itself `onDarkModeChange` would
   * write back "light" or "dark" — and picking "Auto" would stop following the
   * device the moment the reveal finished. The choice is stashed here on the
   * way in and written back on the way out instead.
   */
  const pending = useRef<ThemeChoice | null>(null);

  const { ref: buttonRef, toggleSwitchTheme } = useModeAnimation({
    isDarkMode: isDark,
    onDarkModeChange: (next) => {
      setTheme(pending.current ?? (next ? "dark" : "light"));
      pending.current = null;
    },
  });

  useLayoutEffect(() => {
    if (from) buttonRef.current = from.current;
  }, [from, buttonRef]);

  const choose = (next: ThemeChoice) => {
    if (next === active) return;
    // Only a switch the eye can see is worth a reveal. Choosing "Auto" on a
    // device already showing what "Auto" resolves to changes the preference
    // and nothing else, and animating it would wipe the screen for no reason.
    if (
      !shouldAnimate() ||
      resolveChoice(next, systemTheme) === resolvedTheme
    ) {
      setTheme(next);
      return;
    }
    pending.current = next;
    // The chrome is held still between screens by being a picture of its own,
    // laid over the page's. Here it has to be part of the page, or it would
    // turn all at once before the light had reached it; see `globals.css`.
    const root = document.documentElement;
    root.dataset.themeSpread = "";
    void toggleSwitchTheme().finally(() => {
      delete root.dataset.themeSpread;
    });
  };

  return { ref: buttonRef, active, isDark, choose };
}
