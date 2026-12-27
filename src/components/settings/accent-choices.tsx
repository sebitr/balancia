"use client";

import { useTranslations } from "next-intl";
import type { AccentColor } from "@/modules/profile/accent";
import { AccentSwatches, useAccentChoice } from "./accent-swatches";

/**
 * Seven colours, as the thing they colour.
 *
 * No caption under each swatch: a round of colour is its own name, and seven
 * labels in a row at this size would be seven pieces of text nobody reads. The
 * chosen one names itself once, beside the section label, which is where
 * somebody looks to find out what they just picked.
 *
 * No toast either. Everything accent-coloured on screen has already changed,
 * which says more than a line of text can, and the way back is the swatch
 * still sitting right there. `useAccentChoice` says how it is painted.
 */
export function AccentChoices({ current }: { current: AccentColor }) {
  const t = useTranslations("userSettings");
  const { chosen, choose } = useAccentChoice(current);

  return (
    <section className="flex shrink-0 flex-col gap-2.25">
      <div className="flex items-baseline justify-between gap-3 px-1.5">
        <h2
          id="accent-label"
          className="text-2xs font-semibold tracking-[0.11em] text-muted-foreground uppercase"
        >
          {t("accent")}
        </h2>
        <span className="shrink-0 text-2xs text-muted-foreground">
          {t(`accents.${chosen}` as Parameters<typeof t>[0])}
        </span>
      </div>

      <AccentSwatches
        labelledBy="accent-label"
        chosen={chosen}
        onChoose={choose}
        className="rounded-2xl bg-card px-3 py-3.5 ring-1 ring-foreground/10"
      />

      <p className="px-1.5 text-xs leading-relaxed text-pretty text-muted-foreground">
        {t("accentNote")}
      </p>
    </section>
  );
}
