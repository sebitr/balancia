"use client";

import { useId, useState } from "react";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { cn } from "@/lib/utils";
import { LABEL } from "@/components/ui/section-heading";

/**
 * "Name that stays", F2: which of the two names the kept place carries.
 *
 * The kept place's own name is chosen to begin with (§10, answer 4). The
 * choice rides in the form it sits in as `keptName`, which `MergeForm` reads
 * when the merge is pressed; nothing is written by choosing, and nothing is
 * said either, since the radio that moved is the whole answer.
 *
 * The words arrive from the server already in the reader's language: this
 * component is drawn on a group's screen and on the inbox, which carry
 * different catalogues.
 */
export function NameChoice({
  kept,
  merged,
  legend,
  keptCaption,
  legendClassName = LABEL,
}: {
  kept: string;
  merged: string;
  /** "Name that stays". */
  legend: string;
  /** "Name of the place you keep", under the kept name. */
  keptCaption: string;
  /** The style of the headings around it. */
  legendClassName?: string;
}) {
  const id = useId();
  const [value, setValue] = useState(kept);
  const options = [
    { value: kept, caption: keptCaption },
    { value: merged, caption: null },
  ];

  return (
    <section className="flex flex-col gap-2">
      <h2 id={`${id}-legend`} className={legendClassName}>
        {legend}
      </h2>
      <input type="hidden" name="keptName" value={value} />
      <RadioGroup
        aria-labelledby={`${id}-legend`}
        value={value}
        onValueChange={setValue}
        className="flex flex-col gap-0 overflow-hidden rounded-xl bg-card ring-1 ring-border"
      >
        {options.map((option, index) => {
          const itemId = `${id}-${index}`;
          return (
            <label
              key={option.value}
              htmlFor={itemId}
              className={cn(
                "flex min-h-12 cursor-pointer items-center gap-3 border-b border-border px-3.5 py-2.5 last:border-b-0 hover:bg-wash-1",
                value === option.value &&
                  "bg-[color-mix(in_oklch,var(--primary)_10%,transparent)]",
              )}
            >
              <RadioGroupItem
                id={itemId}
                value={option.value}
                className="size-5"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">
                  {option.value}
                </span>
                {option.caption && (
                  <span className="text-xs text-muted-foreground">
                    {option.caption}
                  </span>
                )}
              </span>
            </label>
          );
        })}
      </RadioGroup>
    </section>
  );
}
