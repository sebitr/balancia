"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft } from "lucide-react";
import { SheetTitle } from "@/components/ui/sheet";
import {
  GROUP_ICONS,
  GROUP_ICON_COLORS,
  type GroupIcon,
  type GroupIconColor,
} from "@/modules/groups/icons";
import { GROUP_ICON_GLYPHS, groupAccent } from "@/components/groups/group-icon";
import { rovingChoice } from "@/components/ui/roving-choice";
import { cn } from "@/lib/utils";
import { LABEL } from "@/components/ui/section-heading";

/**
 * Choosing a group's icon and accent.
 *
 * The second view of the create sheet rather than a screen of its own: the
 * name field is repeated here and bound to the same state, so the two things
 * you are deciding between — what it is called and what it looks like — are
 * never on opposite sides of a navigation.
 *
 * Every choice applies immediately. There is nothing to confirm and so no
 * cancel: `Terminé` and the back arrow do the same thing.
 *
 * The catalogue below is provisional — see `@/modules/groups/icons`. Each tile
 * is still named in the reader's language: a slug read aloud is English to a
 * French screen reader, and "cart" is not the word anybody would use for the
 * trolley it draws. A new icon needs a name in `groupForm.iconNames`, and the
 * compiler says so if it is missing.
 */
export function GroupIconPicker({
  name,
  onName,
  icon,
  color,
  onIcon,
  onColor,
  onBack,
  title,
  error,
  children,
}: {
  name: string;
  onName: (value: string) => void;
  icon: GroupIcon | null;
  color: GroupIconColor;
  onIcon: (icon: GroupIcon | null) => void;
  onColor: (color: GroupIconColor) => void;
  onBack: () => void;
  /** What the view is called where it holds more than the icon. */
  title?: string;
  /** Said under the name, when it is one the group cannot have. */
  error?: string;
  /** More about the group, between its name and its colour. */
  children?: ReactNode;
}) {
  const t = useTranslations("groupForm");
  const tCommon = useTranslations("common");
  const errorId = useId();
  const accent = groupAccent(color);
  const Chosen = icon ? GROUP_ICON_GLYPHS[icon] : null;
  const colorKeys = rovingChoice({
    values: GROUP_ICON_COLORS,
    selected: color,
    onSelect: onColor,
  });
  const iconKeys = rovingChoice({
    values: GROUP_ICONS,
    selected: icon,
    onSelect: onIcon,
    // The grid's own width, so up and down move a row.
    columns: 5,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in-0 motion-safe:slide-in-from-right-3">
      <header className="flex shrink-0 items-center gap-1 px-5 pt-2.5 pb-3.5">
        <button
          type="button"
          onClick={onBack}
          className="tap-target -ml-1.5 flex size-8 shrink-0 items-center justify-center rounded-full text-foreground transition-colors duration-150 hover:bg-wash-3"
        >
          <ArrowLeft aria-hidden="true" className="size-[18px]" />
          <span className="sr-only">{tCommon("back")}</span>
        </button>
        <SheetTitle className="flex-1 text-lg font-semibold tracking-[-0.01em]">
          {title ?? t("iconTitle")}
        </SheetTitle>
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-[22px] overflow-y-auto px-5 pb-3">
        <div className="flex items-center gap-3.5">
          <span
            aria-hidden="true"
            className="flex size-16 shrink-0 items-center justify-center rounded-xl bg-wash-2"
            style={
              Chosen
                ? {
                    background: `color-mix(in oklch, ${accent} 20%, transparent)`,
                    color: accent,
                  }
                : undefined
            }
          >
            {Chosen ? (
              <Chosen
                strokeWidth={1.6}
                strokeLinecap="round"
                strokeLinejoin="round"
                className="size-[30px]"
              />
            ) : (
              <span className="text-lg font-semibold text-muted-foreground">
                {name.trim().slice(0, 1).toUpperCase()}
              </span>
            )}
          </span>
          {/* The same state as the field on the form view: editing either
              edits the group's name. */}
          <input
            value={name}
            onChange={(event) => onName(event.target.value)}
            maxLength={120}
            autoComplete="off"
            aria-label={t("name")}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            placeholder={t("name")}
            className="h-11 min-w-0 flex-1 rounded-xl bg-transparent px-3.5 text-base font-semibold inset-ring inset-ring-foreground/10 outline-none placeholder:font-medium placeholder:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-primary/28 focus-visible:inset-ring-primary"
          />
        </div>
        {error && (
          <p id={errorId} className="-mt-3 text-sm text-destructive-ink">
            {error}
          </p>
        )}

        {children}

        <section className="flex flex-col gap-2.5">
          <span className={LABEL}>{t("iconColorLabel")}</span>
          <div
            role="radiogroup"
            aria-label={t("iconColorLabel")}
            className="flex gap-2.5"
          >
            {GROUP_ICON_COLORS.map((swatch) => {
              const selected = swatch === color;
              const swatchName = t(`colorNames.${swatch}`);
              return (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={swatchName}
                  {...colorKeys(swatch)}
                  onClick={() => onColor(swatch)}
                  className={cn(
                    "tap-target size-9 rounded-full transition-transform duration-150",
                    selected ? "scale-100" : "scale-[0.86]",
                  )}
                  style={{
                    background: groupAccent(swatch),
                    boxShadow: selected
                      ? `0 0 0 2px var(--card), 0 0 0 4px ${groupAccent(swatch)}`
                      : undefined,
                  }}
                />
              );
            })}
          </div>
        </section>

        <section className="flex flex-col gap-2.5">
          <span className={LABEL}>{t("iconLabel")}</span>
          <div
            role="radiogroup"
            aria-label={t("iconLabel")}
            className="grid grid-cols-5 gap-2"
          >
            {GROUP_ICONS.map((slug) => {
              const Glyph = GROUP_ICON_GLYPHS[slug];
              const selected = slug === icon;
              const iconName = t(`iconNames.${slug}`);
              return (
                <button
                  key={slug}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  aria-label={iconName}
                  {...iconKeys(slug)}
                  onClick={() => onIcon(slug)}
                  className={cn(
                    "flex aspect-square items-center justify-center rounded-lg transition-colors duration-150",
                    selected
                      ? ""
                      : "bg-wash-2 text-foreground/85 inset-ring inset-ring-foreground/8",
                  )}
                  style={
                    selected
                      ? {
                          background: `color-mix(in oklch, ${accent} 18%, transparent)`,
                          boxShadow: `inset 0 0 0 1px ${accent}`,
                          color: accent,
                        }
                      : undefined
                  }
                >
                  <Glyph
                    strokeWidth={1.6}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    className="size-[22px]"
                  />
                </button>
              );
            })}
          </div>
        </section>
      </div>

      <footer className="shrink-0 bg-linear-to-t from-card from-62% to-transparent px-5 pt-3 pb-[22px]">
        <button
          type="button"
          onClick={onBack}
          className="h-[50px] w-full rounded-xl bg-primary text-sm font-semibold text-primary-foreground transition-[filter,translate] duration-150 hover:brightness-105 active:translate-y-px"
        >
          {t("done")}
        </button>
      </footer>
    </div>
  );
}
