"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useId,
  useRef,
  useState,
  useTransition,
  type ReactNode,
  type RefObject,
} from "react";
import { useLocale, useTranslations } from "next-intl";
import { LogOut, Monitor, Moon, Settings, Sun } from "lucide-react";
import { PUSH } from "@/components/motion/transitions";
import {
  AccentSwatches,
  useAccentChoice,
} from "@/components/settings/accent-swatches";
import { rememberOrigin } from "@/components/settings/settings-origin";
import { SignOutSheet } from "@/components/settings/sign-out-sheet";
import {
  THEME_CHOICES,
  useThemeChoice,
  type ThemeChoice,
} from "@/components/theme/use-theme-choice";
import { DrawnInitials } from "@/components/ui/drawn-initials";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { rovingChoice } from "@/components/ui/roving-choice";
import { SlidingTray } from "@/components/ui/sliding-tray";
import { setLocaleAction } from "@/i18n/actions";
import {
  DEFAULT_LOCALE,
  isAppLocale,
  LOCALES,
  LOCALE_LABELS,
} from "@/i18n/locales";
import { cn } from "@/lib/utils";
import type { AccentColor } from "@/modules/profile/accent";
import { SidebarTip, useSidebar } from "./sidebar-context";
import { TideLabel } from "./tide/tide";

/** What the account's panel shows, read with the page. */
export interface ShellAccount {
  readonly email: string;
  readonly accent: AccentColor;
  /** The public demo, whose sign-out has a sentence of its own. */
  readonly demo: boolean;
}

export type ShellActor =
  | { readonly label: string; readonly isGuest: true }
  | {
      readonly label: string;
      readonly isGuest: false;
      readonly account: ShellAccount;
    };

function initialsOf(label: string): string {
  const parts = label.trim().split(/\s+/).slice(0, 2);
  return parts.map((part) => part[0]?.toUpperCase() ?? "").join("") || "?";
}

/**
 * The account: a solid round of the reader's accent with their initials, in
 * the phone's header and at the foot of the desktop menu.
 *
 * It has been a dropdown of nine things, and then a link straight to the
 * settings hub, because a menu of destinations has to be read before any of
 * them can be chosen. It opens a panel again, and what keeps that from being
 * the dropdown is what is in it: not places, but the three things worth
 * changing without leaving the screen they change, the theme, the colour and
 * the language, each showing what it is set to. The panel stays open while
 * they are tried. Everything else is one press away behind Settings, which
 * remembers the screen it was pressed on so that the hub's ✕ comes back here
 * (see `settings-origin.ts`).
 *
 * A guest has no account behind the avatar and gets no panel: the same
 * initials and their name, and the theme beside them.
 *
 * Named for whose it is, not "Settings": inside a group the tab bar already
 * has a Settings, for the group's.
 */
export function UserMenu({
  actor,
  variant = "header",
}: {
  actor: ShellActor;
  variant?: "header" | "sidebar";
}) {
  if (actor.isGuest) return <Guest label={actor.label} variant={variant} />;
  return (
    <AccountMenu
      label={actor.label}
      account={actor.account}
      variant={variant}
    />
  );
}

function Guest({
  label,
  variant,
}: {
  label: string;
  variant: "header" | "sidebar";
}) {
  const tCommon = useTranslations("common");
  const { collapsed } = useSidebar();

  if (variant === "sidebar") {
    return (
      <span
        className={cn(
          "flex min-w-0 items-center gap-2.5 p-1",
          collapsed ? "w-11" : "flex-1",
        )}
      >
        <MenuAvatar label={label} />
        <MenuWords label={label} secondary={tCommon("guest")} />
      </span>
    );
  }
  return (
    <span className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className="flex size-7 items-center justify-center rounded-full bg-accent text-2xs font-medium text-accent-foreground">
        <DrawnInitials initials={initialsOf(label)} />
      </span>
      <span className="hidden sm:inline">
        {label} · {tCommon("guest")}
      </span>
    </span>
  );
}

function AccountMenu({
  label,
  account,
  variant,
}: {
  label: string;
  account: ShellAccount;
  variant: "header" | "sidebar";
}) {
  const t = useTranslations("userSettings");
  const { collapsed } = useSidebar();
  const [open, setOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  // Out here and not in the panel, which is forgotten each time it closes.
  const accent = useAccentChoice(account.accent);
  /** Where a new theme spreads out from. */
  const avatar = useRef<HTMLButtonElement>(null);

  const inMenu = variant === "sidebar";
  // The two stacked lines, with the pause between them that stacking shows.
  const name = inMenu ? `${label}, ${t("yourAccount")}` : t("yourAccount");

  const trigger = inMenu ? (
    <PopoverTrigger
      ref={avatar}
      aria-label={name}
      className={cn(
        "tap-target flex min-w-0 items-center gap-2.5 overflow-hidden rounded-[14px] p-1 text-left whitespace-nowrap transition-colors hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none aria-expanded:bg-wash-2 motion-reduce:transition-none",
        collapsed ? "w-11" : "flex-1",
      )}
    >
      <MenuAvatar label={label} />
      <MenuWords label={label} secondary={t("yourAccount")} />
    </PopoverTrigger>
  ) : (
    <PopoverTrigger
      ref={avatar}
      aria-label={name}
      className="tap-target ml-1 flex size-8 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground motion-press focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-none"
    >
      <DrawnInitials initials={initialsOf(label)} />
    </PopoverTrigger>
  );

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        {inMenu ? (
          <SidebarTip content={`${label} · ${t("yourAccount")}`}>
            {trigger}
          </SidebarTip>
        ) : (
          trigger
        )}
        <PopoverContent
          aria-label={t("yourAccount")}
          side={inMenu ? "top" : "bottom"}
          align={inMenu ? "start" : "end"}
          sideOffset={inMenu ? 8 : 12}
          collisionPadding={12}
          className="max-h-(--radix-popover-content-available-height) w-80 max-w-[calc(100vw-1.5rem)] gap-0 overflow-y-auto rounded-2xl bg-card p-0 text-card-foreground shadow-raised"
        >
          <AccountPanel
            label={label}
            email={account.email}
            accent={accent}
            origin={avatar}
            onLeave={() => setOpen(false)}
            onSignOut={() => {
              setOpen(false);
              setSigningOut(true);
            }}
          />
        </PopoverContent>
      </Popover>
      <SignOutSheet
        open={signingOut}
        onOpenChange={setSigningOut}
        demo={account.demo}
      />
    </>
  );
}

const THEME_ICONS = { system: Monitor, light: Sun, dark: Moon } as const;

/** Mounted while the panel is open and only then, so never on the server. */
function AccountPanel({
  label,
  email,
  accent,
  origin,
  onLeave,
  onSignOut,
}: {
  label: string;
  email: string;
  accent: ReturnType<typeof useAccentChoice>;
  origin: RefObject<HTMLButtonElement | null>;
  onLeave: () => void;
  onSignOut: () => void;
}) {
  const t = useTranslations("userSettings");
  const accentLabel = useId();
  const theme = useThemeChoice(origin);
  const language = useLanguageChoice();

  const themes: Record<ThemeChoice, string> = {
    system: t("themeSystem"),
    light: t("themeLight"),
    dark: t("themeDark"),
  };

  return (
    <>
      <div className="flex items-center gap-3 border-b px-4 py-3.5">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-primary-foreground"
        >
          <DrawnInitials initials={initialsOf(label)} />
        </span>
        <span className="flex min-w-0 flex-col leading-tight">
          <span className="truncate text-sm font-medium">{label}</span>
          <span className="truncate text-xs text-muted-foreground">
            {email}
          </span>
        </span>
      </div>

      <div className="flex flex-col gap-4 px-4 py-4">
        <Choice
          label={t("theme")}
          values={THEME_CHOICES}
          selected={theme.active}
          onSelect={theme.choose}
        >
          {(value) => {
            const Icon = THEME_ICONS[value];
            return (
              <>
                <Icon aria-hidden="true" className="size-3.5 shrink-0" />
                {themes[value]}
              </>
            );
          }}
        </Choice>

        <div className="flex flex-col gap-2">
          <div className="flex items-baseline justify-between gap-3 text-xs">
            <span id={accentLabel} className="font-medium">
              {t("accent")}
            </span>
            <span className="text-muted-foreground">
              {t(`accents.${accent.chosen}` as Parameters<typeof t>[0])}
            </span>
          </div>
          <AccentSwatches
            labelledBy={accentLabel}
            chosen={accent.chosen}
            onChoose={accent.choose}
          />
        </div>

        <Choice
          label={t("language")}
          values={LOCALES}
          selected={language.locale}
          onSelect={language.choose}
          // Each in itself, so "English" reads as English from a French screen.
          lang={(value) => value}
        >
          {(value) => LOCALE_LABELS[value]}
        </Choice>
      </div>

      <div className="flex flex-col border-t p-2">
        <Link
          href="/settings"
          transitionTypes={PUSH}
          onClick={() => {
            rememberOrigin();
            onLeave();
          }}
          className={ACT}
        >
          <Settings
            aria-hidden="true"
            className="size-[18px] text-muted-foreground"
          />
          {t("title")}
        </Link>
        <button type="button" onClick={onSignOut} className={ACT}>
          <LogOut
            aria-hidden="true"
            className="size-[18px] text-muted-foreground"
          />
          {t("signOut")}
        </button>
      </div>
    </>
  );
}

const ACT =
  "flex h-11 items-center gap-3 rounded-[10px] px-2 text-left text-sm transition-colors hover:bg-wash-2 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none lg:h-10";

/** One of a few, side by side: chosen by a press, and changed at once. */
function Choice<T extends string>({
  label,
  values,
  selected,
  onSelect,
  lang,
  children,
}: {
  label: string;
  values: readonly T[];
  selected: T;
  onSelect: (value: T) => void;
  lang?: (value: T) => string;
  children: (value: T) => ReactNode;
}) {
  const id = useId();
  const roving = rovingChoice({ values, selected, onSelect });
  return (
    <div className="flex flex-col gap-2">
      <span id={id} className="text-xs font-medium">
        {label}
      </span>
      <SlidingTray
        role="radiogroup"
        aria-labelledby={id}
        highlightClassName="rounded-[9px] bg-accent dark:bg-wash-4"
        className="flex gap-0.5 rounded-xl bg-wash-2 p-[3px]"
      >
        {values.map((value) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={value === selected}
            data-chosen={value === selected || undefined}
            lang={lang?.(value)}
            onClick={() => onSelect(value)}
            {...roving(value)}
            className={cn(
              "tap-target flex h-8 min-w-0 flex-1 items-center justify-center gap-1.5 rounded-[9px] px-1 text-xs whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none",
              value === selected
                ? "bg-accent font-semibold text-accent-foreground dark:bg-wash-4"
                : "font-medium text-muted-foreground hover:text-foreground",
            )}
          >
            {children(value)}
          </button>
        ))}
      </SlidingTray>
    </div>
  );
}

/** The language, and the page drawn again in it: every word is the server's. */
function useLanguageChoice() {
  const router = useRouter();
  const requested = useLocale();
  const [, startTransition] = useTransition();
  const locale = isAppLocale(requested) ? requested : DEFAULT_LOCALE;
  return {
    locale,
    choose: (next: (typeof LOCALES)[number]) => {
      if (next === locale) return;
      startTransition(async () => {
        await setLocaleAction(next);
        router.refresh();
      });
    },
  };
}

/** Cream on the menu, with the menu's own colour for the letters. */
function MenuAvatar({ label }: { label: string }) {
  return (
    <span
      aria-hidden="true"
      className="flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-xs font-semibold text-sidebar"
    >
      <DrawnInitials initials={initialsOf(label)} />
    </span>
  );
}

function MenuWords({ label, secondary }: { label: string; secondary: string }) {
  return (
    <TideLabel className="flex min-w-0 flex-col leading-tight">
      {/* A space between the two lines, which a flex column does not draw:
          the control's name says them as two words, so its text has to. */}
      <span className="truncate text-sm font-medium">{label}</span>{" "}
      <span className="truncate text-xs text-muted-foreground">
        {secondary}
      </span>
    </TideLabel>
  );
}
