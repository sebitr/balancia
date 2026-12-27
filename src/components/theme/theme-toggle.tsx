"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { Moon, Sun } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  isThemeChoice,
  THEME_CHOICES,
  useThemeChoice,
  type ThemeChoice,
} from "./use-theme-choice";

/**
 * The theme picker in the app header, with a circular reveal on the switch.
 *
 * Three choices rather than two. A plain toggle can only ever hold light and
 * dark, so the first tap on it threw away "follow my device" with no way back
 * to it short of the settings screen — and on a phone that is where the
 * preference came from in the first place.
 *
 * `useThemeChoice` drives it.
 */
/**
 * Never changes after hydration, so there is nothing to subscribe to — the
 * client/server snapshot pair below is only being used to detect that
 * hydration has happened.
 */
const subscribeToNothing = () => () => {};

export function ThemeToggle({ className }: { className?: string }) {
  const t = useTranslations("theme");
  const mounted = useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false,
  );

  // Before the provider has read storage the resolved theme is unknown, and
  // the hook syncs `<html>` to whatever it is handed — on a dark page that
  // would strip the class and flash white for a frame. Hold an inert button of
  // the same size until the real value is available.
  if (!mounted) {
    return (
      <Button
        variant="ghost"
        size="icon"
        className={className}
        aria-label={t("menu")}
        disabled
      >
        <Sun aria-hidden="true" />
      </Button>
    );
  }

  return <AnimatedThemeToggle className={className} />;
}

function AnimatedThemeToggle({ className }: { className?: string }) {
  const t = useTranslations("theme");
  const tSettings = useTranslations("userSettings");
  const { ref, active, isDark, choose } = useThemeChoice();

  const labels: Record<ThemeChoice, string> = {
    system: tSettings("themeSystem"),
    light: tSettings("themeLight"),
    dark: tSettings("themeDark"),
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            ref={ref}
            variant="ghost"
            size="icon"
            className={className}
            aria-label={`${t("menu")}: ${labels[active]}`}
          />
        }
      >
        {isDark ? <Moon aria-hidden="true" /> : <Sun aria-hidden="true" />}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-40">
        <DropdownMenuRadioGroup
          value={active}
          onValueChange={(next) => {
            if (isThemeChoice(next)) choose(next);
          }}
        >
          {THEME_CHOICES.map((choice) => (
            <DropdownMenuRadioItem key={choice} value={choice}>
              {labels[choice]}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
