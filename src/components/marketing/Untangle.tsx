"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, useInView } from "motion/react";
import * as m from "motion/react-m";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { formatEuros, untangle, type PersonId } from "./assistant-scenes";
import { useReducedMotion } from "./use-reduced-motion";

/**
 * Twelve debts becoming three repayments, which is the one thing the product
 * does that a spreadsheet does not.
 *
 * It turns by itself while it is on screen, and stops for good the first time
 * the reader presses the button: from then on it is theirs. The server renders
 * it untangled, which is also what a reader who asked for less motion keeps.
 */

const EASE = [0.23, 1, 0.32, 1] as const;
const TURN_MS = 4_200;

/** The settled debts step back, but stay text: 4.5:1 on the white card. */
const FADED = 0.62;

/** How far each IOU sits off straight: a pile, not a table. */
const CROOKED = [-3, 2, -1.5, 3.5, -2.5, 1.5, 3, -3.5, 2.5, -1, 1, -2];

export function Untangle() {
  const t = useTranslations("marketing.untangle");
  const td = useTranslations("marketing.demo");
  const locale = useLocale();
  const reduced = useReducedMotion();

  const { ious, transfers, iouTotal, transferTotal } = useMemo(
    () => untangle(),
    [],
  );
  const [untangled, setUntangled] = useState(true);
  const [theirs, setTheirs] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const inView = useInView(ref, { amount: 0.4 });

  useEffect(() => {
    if (theirs || reduced || !inView) return;
    const turn = setInterval(() => setUntangled((value) => !value), TURN_MS);
    return () => clearInterval(turn);
  }, [theirs, reduced, inView]);

  const money = (amount: bigint) => formatEuros(amount, locale);
  const nameOf = (id: PersonId) => td(`people.${id}.name`);

  return (
    <div
      ref={ref}
      className="mt-11 grid gap-5 md:grid-cols-[minmax(0,6fr)_minmax(0,5fr)]"
    >
      <div className="rounded-3xl bg-card p-5 shadow-[0_0_0_1px_oklch(0.226_0.072_319_/_0.09)] sm:p-7">
        <p className="text-xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {t("before")}
        </p>
        <ul className="mt-5 flex flex-wrap gap-2.5">
          {ious.map((iou, index) => (
            <m.li
              key={`${index}-${iou.from}-${iou.to}`}
              initial={false}
              animate={
                untangled
                  ? { rotate: 0, opacity: FADED, scale: 0.96 }
                  : {
                      rotate: CROOKED[index % CROOKED.length],
                      opacity: 1,
                      scale: 1,
                    }
              }
              transition={{
                duration: 0.5,
                ease: EASE,
                delay: index * 0.03,
              }}
              className="rounded-full border border-dashed border-marketing-link/55 px-3 py-1.5 text-[13.5px] whitespace-nowrap tabular-nums"
            >
              {nameOf(iou.from)}{" "}
              <span aria-hidden="true" className="text-marketing-link">
                →
              </span>{" "}
              {nameOf(iou.to)}{" "}
              <span className="font-semibold">{money(iou.amount)}</span>
            </m.li>
          ))}
        </ul>
        <button
          type="button"
          onClick={() => {
            setTheirs(true);
            setUntangled((value) => !value);
          }}
          className="mt-7 inline-flex h-12 items-center rounded-[13px] bg-marketing-plum px-5 text-[15px] font-semibold text-marketing-cream transition-transform duration-150 active:scale-[0.97]"
        >
          {untangled ? t("tangle") : t("untangle")}
        </button>
      </div>

      <div className="flex flex-col rounded-3xl bg-marketing-plum p-5 text-marketing-cream sm:p-7">
        <div className="flex items-end gap-4">
          <div className="relative h-[104px] w-[112px] shrink-0 overflow-hidden">
            <AnimatePresence initial={false} mode="wait">
              <m.span
                key={untangled ? "after" : "before"}
                initial={{ y: 60, opacity: 0 }}
                animate={{ y: 0, opacity: 1 }}
                exit={{ y: -60, opacity: 0 }}
                transition={{ duration: 0.32, ease: EASE }}
                className="font-editorial absolute inset-0 text-[104px] leading-none text-primary tabular-nums"
              >
                {untangled ? transfers.length : ious.length}
              </m.span>
            </AnimatePresence>
          </div>
          <p className="pb-3 text-[17px] leading-snug text-marketing-dark-trust">
            {untangled ? t("countRepayments") : t("countIous")}
          </p>
        </div>

        <ul className="mt-6 min-h-[156px] space-y-2.5">
          {transfers.map((transfer, index) => (
            <m.li
              key={`${transfer.from}-${transfer.to}`}
              initial={false}
              animate={
                untangled
                  ? { opacity: 1, y: 0, scale: 1 }
                  : { opacity: 0, y: 12, scale: 0.95 }
              }
              transition={{
                duration: 0.45,
                ease: EASE,
                delay: untangled ? 0.25 + index * 0.08 : 0,
              }}
              className={cn(
                "flex items-center justify-between gap-3 rounded-2xl bg-white/8 px-4 py-3 text-[15px]",
              )}
            >
              <span>
                {nameOf(transfer.from)}{" "}
                <span aria-hidden="true" className="text-primary">
                  →
                </span>{" "}
                {nameOf(transfer.to)}
              </span>
              <span className="font-semibold tabular-nums">
                {money(transfer.amount)}
              </span>
            </m.li>
          ))}
        </ul>

        <p className="mt-auto border-t border-white/12 pt-4 text-sm leading-relaxed text-pretty text-marketing-dark-muted">
          {t("summary", {
            ious: money(iouTotal),
            repayments: money(transferTotal),
          })}
        </p>
      </div>
    </div>
  );
}
