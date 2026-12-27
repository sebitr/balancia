"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Check } from "lucide-react";
import { toast } from "sonner";
import {
  ACCENT_COLORS,
  accentCss,
  accentTokens,
  type AccentColor,
} from "@/modules/profile/accent";
import { setAccentColorAction } from "@/modules/profile/actions";
import { cn } from "@/lib/utils";

/**
 * The accent, painted before it is written.
 *
 * It reaches the app as `--primary` on the document root, and the server puts
 * it there on the next render — but the tap has to recolour the tick that just
 * moved, along with every other accent on screen. So the tokens are set on
 * `documentElement` first and the action follows; a refused write puts both
 * back rather than leaving the app a colour the account did not keep. Ten
 * variables move and no more — the fill, the ring, and in each theme the
 * accent's ink and the ground of the desktop menu. The money colours are not
 * among them: green means the same thing on every account.
 */
export function useAccentChoice(current: AccentColor) {
  const t = useTranslations("userSettings");
  const [chosen, setChosen] = useState<AccentColor>(current);
  const [, startTransition] = useTransition();

  // Chosen somewhere else since: the phone's header and the desktop menu each
  // hold one of these, and only one of them is on screen.
  const [known, setKnown] = useState(current);
  if (known !== current) {
    setKnown(current);
    setChosen(current);
  }

  const choose = (next: AccentColor) => {
    if (next === chosen) return;
    const previous = chosen;
    setChosen(next);
    paint(next);
    startTransition(async () => {
      const result = await setAccentColorAction(next);
      if (!result.ok) {
        setChosen(previous);
        paint(previous);
        toast.error(result.error ?? t("accentFailed"));
      }
    });
  };

  return { chosen, choose };
}

function paint(accent: AccentColor) {
  const style = document.documentElement.style;
  for (const [token, value] of Object.entries(accentTokens(accent))) {
    style.setProperty(token, value);
  }
}

/** The seven colours in a row, as the thing they colour. */
export function AccentSwatches({
  labelledBy,
  chosen,
  onChoose,
  className,
}: {
  labelledBy: string;
  chosen: AccentColor;
  onChoose: (accent: AccentColor) => void;
  className?: string;
}) {
  const t = useTranslations("userSettings");
  return (
    <RadioGroup
      aria-labelledby={labelledBy}
      value={chosen}
      onValueChange={(next) => onChoose(next as AccentColor)}
      className={cn("flex items-center justify-between gap-1", className)}
    >
      {ACCENT_COLORS.map((accent) => (
        <Radio.Root
          nativeButton
          render={<button />}
          key={accent}
          value={accent}
          aria-label={t(`accents.${accent}` as Parameters<typeof t>[0])}
          className="group flex size-8.5 shrink-0 items-center justify-center rounded-full transition-shadow focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none"
          style={{
            background: accentCss(accent),
            // The inner gap is the card's own colour, so the ring reads as a
            // halo around the swatch rather than a second colour on it.
            boxShadow:
              chosen === accent
                ? `0 0 0 2px var(--card), 0 0 0 4px ${accentCss(accent)}`
                : undefined,
          }}
        >
          {/* Plum on all seven: every one sits between 0.70 and 0.78
              lightness, which is exactly why the palette stops there. */}
          <Check
            aria-hidden="true"
            className="size-3.5 text-primary-foreground opacity-0 group-data-checked:opacity-100"
            strokeWidth={3}
          />
        </Radio.Root>
      ))}
    </RadioGroup>
  );
}
