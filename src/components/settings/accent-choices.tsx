"use client";

import { useTranslations } from "next-intl";
import type { AccentColor } from "@/modules/profile/accent";
import { AccentSwatches, useAccentChoice } from "./accent-swatches";
import { SECTION_HEADING } from "@/components/ui/section-heading";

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
    <section className="flex shrink-0 flex-col gap-2 not-first:mt-2.5">
      <div className="flex items-baseline justify-between gap-3">
        <h2 id="accent-label" className={SECTION_HEADING}>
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
        className="rounded-xl bg-card px-3 py-3.5 ring-1 ring-foreground/10"
      />

      <p className="text-xs leading-relaxed text-pretty text-muted-foreground">
        {t("accentNote")}
      </p>
    </section>
  );
}
