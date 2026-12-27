"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowDownLeft, ArrowUpRight, Check, Pause, Play } from "lucide-react";
import { AnimatePresence, useInView } from "motion/react";
import * as m from "motion/react-m";
import { useLocale, useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import {
  CURRENCY,
  DINNER_FIRST,
  DINNER_FIXED,
  PERSON_IDS,
  PERSON_INITIALS,
  SCENE_IDS,
  SCENE_TOOLS,
  YOU,
  formatEuros,
  ledgerStates,
  sharesOf,
  type PersonId,
  type SceneEntry,
  type SceneId,
} from "./assistant-scenes";
import { useReducedMotion } from "./use-reduced-motion";

/**
 * The hero: somebody tells their assistant what they paid, and the group's
 * ledger answers.
 *
 * Three beats, the same every time — what was said, the tool it reached, what
 * changed — because that is the whole of what connecting an assistant does
 * and a paragraph describing it had been the page's least-read section. The
 * conversation is an example and its caption says so; the figures are not,
 * they come from `assistant-scenes.ts`.
 *
 * The server renders the first request already answered, so the page is
 * complete before any script runs and for a reader who asked for less motion,
 * who gets each scene finished the moment they press it. Playing starts only
 * once the stage is on screen, stops when it leaves, and has a pause button:
 * something that moves by itself for longer than five seconds has to be
 * stoppable (WCAG 2.2.2).
 */

/** What has happened so far in the scene being played. */
type Phase = 0 | 1 | 2 | 3; // typing · tool running · ledger changed · answered

const TYPE_MS = 26;
const HOLD_MS = 4_200;
const EASE = [0.23, 1, 0.32, 1] as const;

const pop = {
  initial: { opacity: 0, y: 10, scale: 0.97 },
  animate: { opacity: 1, y: 0, scale: 1 },
  transition: { duration: 0.4, ease: EASE },
};

export function AssistantStage() {
  const t = useTranslations("marketing.stage");
  const td = useTranslations("marketing.demo");
  const locale = useLocale();
  const reduced = useReducedMotion();

  const states = useMemo(() => ledgerStates(), []);
  const [scene, setScene] = useState(0);
  const [phase, setPhase] = useState<Phase>(3);
  const [typed, setTyped] = useState(Number.POSITIVE_INFINITY);
  // Counts plays, so that the same scene pressed twice plays twice.
  const [run, setRun] = useState(0);
  const [paused, setPaused] = useState(false);

  const stageRef = useRef<HTMLDivElement>(null);
  const inView = useInView(stageRef, { amount: 0.35 });

  const money = (amount: bigint) => formatEuros(amount, locale);
  const nameOf = (id: PersonId) => td(`people.${id}.name`);
  const list = (items: string[]) =>
    new Intl.ListFormat(locale, { style: "long", type: "conjunction" }).format(
      items,
    );

  const sceneId: SceneId = SCENE_IDS[scene];
  const fixed = states[3];
  const repaid = states[4];
  const owed = fixed.transfers.find((transfer) => transfer.from === YOU);
  const firstShares = sharesOf(DINNER_FIRST);
  const high = PERSON_IDS.reduce(
    (max, id) => (firstShares[id] > max ? firstShares[id] : max),
    0n,
  );
  const low = PERSON_IDS.reduce(
    (min, id) => (firstShares[id] < min ? firstShares[id] : min),
    high,
  );
  const inSentence = (id: PersonId) => (id === YOU ? t("youWord") : nameOf(id));
  const sharing = (amount: bigint) =>
    list(PERSON_IDS.filter((id) => firstShares[id] === amount).map(inSentence));

  const says: Record<SceneId, string> = {
    ask: t("scenes.ask.say", { group: td("groupName") }),
    add: t("scenes.add.say", { amount: money(DINNER_FIRST) }),
    fix: t("scenes.fix.say", { amount: money(DINNER_FIXED) }),
    repay: t("scenes.repay.say", { to: nameOf(owed?.to ?? "mina") }),
  };
  const replies: Record<SceneId, string> = {
    ask: t("scenes.ask.reply", {
      count: states[0].transfers.length,
      list: list(
        states[0].transfers.map((transfer) =>
          transfer.from === YOU
            ? t("youPay", {
                to: nameOf(transfer.to),
                amount: money(transfer.amount),
              })
            : td("transfer", {
                from: nameOf(transfer.from),
                to: nameOf(transfer.to),
                amount: money(transfer.amount),
              }),
        ),
      ),
    }),
    add: t("scenes.add.reply", {
      amount: money(DINNER_FIRST),
      high: money(high),
      highNames: sharing(high),
      low: money(low),
      lowNames: sharing(low),
    }),
    fix: t("scenes.fix.reply", {
      amount: money(DINNER_FIXED),
      share: money(sharesOf(DINNER_FIXED)[YOU]),
      to: nameOf(owed?.to ?? "mina"),
      owed: money(owed?.amount ?? 0n),
    }),
    repay: t("scenes.repay.reply", {
      to: nameOf(owed?.to ?? "mina"),
      amount: money(owed?.amount ?? 0n),
      count: repaid.transfers.length,
    }),
  };
  const say = says[sceneId];

  // Every state change below happens in an event or a timer, never in the
  // body of an effect: the effects only arrange for the next one.
  const play = (next: number) => {
    setScene(next);
    setRun((count) => count + 1);
    if (reduced) {
      setPhase(3);
      setTyped(Number.POSITIVE_INFINITY);
      return;
    }
    setPhase(0);
    setTyped(0);
  };

  // One scene, start to finish. It is not interrupted by scrolling away: a
  // sentence half typed when the reader comes back is worse than one that
  // finished unseen.
  const length = say.length;
  useEffect(() => {
    if (run === 0 || reduced) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    let count = 0;
    const typing = setInterval(() => {
      count += 1;
      setTyped(count);
      if (count < length) return;
      clearInterval(typing);
      timers.push(setTimeout(() => setPhase(1), 300));
      timers.push(setTimeout(() => setPhase(2), 1_250));
      timers.push(setTimeout(() => setPhase(3), 1_900));
    }, TYPE_MS);
    return () => {
      clearInterval(typing);
      timers.forEach(clearTimeout);
    };
  }, [run, reduced, length]);

  // And the next one, once this one has been read.
  const idle = phase === 3;
  useEffect(() => {
    if (!idle || paused || reduced || !inView) return;
    const next = setTimeout(() => {
      setScene((current) => (current + 1) % SCENE_IDS.length);
      setRun((count) => count + 1);
      setPhase(0);
      setTyped(0);
    }, HOLD_MS);
    return () => clearTimeout(next);
  }, [idle, paused, reduced, inView, run]);

  // The ledger is a step behind the conversation until the tool has run.
  const stateIndex = phase >= 2 ? scene + 1 : scene;
  const ledger = states[stateIndex];
  const previous = states[Math.max(0, stateIndex - 1)];
  const fresh = phase >= 2 && scene > 0 && run > 0;
  const asked = phase >= 2 && scene === 0 && run > 0;

  const entryMeta = (entry: SceneEntry) => {
    if (entry.kind === "repayment") {
      return t("youPaidTo", { to: nameOf(entry.to ?? "mina") });
    }
    return entry.payer === YOU
      ? t("youPaid")
      : t("paidBy", { name: nameOf(entry.payer) });
  };

  return (
    <figure className="mt-10">
      <div
        ref={stageRef}
        className="mk-pop relative grid overflow-hidden rounded-3xl shadow-[0_40px_90px_-30px_oklch(0.12_0.05_319_/_0.8),0_0_0_1px_oklch(1_0_0_/_0.1)] md:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]"
      >
        <div className="flex flex-col gap-3.5 bg-marketing-plum-raised p-5 sm:p-[22px]">
          <div className="flex items-center justify-between gap-3 text-xs font-semibold tracking-[0.06em] text-marketing-dark-dim uppercase">
            <span>{t("label")}</span>
            <span className="flex items-center gap-2.5">
              <span className="inline-flex items-center gap-1.5">
                <span className="size-1.5 rounded-full bg-positive" />
                {t("connected")}
              </span>
              {!reduced && (
                <button
                  type="button"
                  onClick={() => setPaused((value) => !value)}
                  aria-label={paused ? t("play") : t("pause")}
                  className="tap-target inline-flex size-7 items-center justify-center rounded-full border border-white/18 text-marketing-cream transition-colors hover:bg-white/8 motion-reduce:hidden"
                >
                  {paused ? (
                    <Play aria-hidden="true" className="size-3" />
                  ) : (
                    <Pause aria-hidden="true" className="size-3" />
                  )}
                </button>
              )}
            </span>
          </div>

          <div className="flex min-h-[270px] flex-1 flex-col justify-end gap-3 md:min-h-[290px]">
            <p
              key={`say-${scene}`}
              className="relative max-w-[88%] self-end rounded-[18px] rounded-br-[6px] bg-marketing-cream px-4 py-3 text-base leading-normal text-marketing-plum"
            >
              {/* The whole sentence, unseen, holds the bubble at its final
                  size so nothing below it moves while the words arrive. */}
              <span aria-hidden="true" className="invisible">
                {say}
              </span>
              <span className="absolute inset-0 px-4 py-3">
                {say.slice(0, typed)}
                {phase === 0 && (
                  <span
                    aria-hidden="true"
                    className="mk-caret ml-0.5 inline-block h-[17px] w-0.5 bg-primary align-[-3px]"
                  />
                )}
              </span>
            </p>
            <AnimatePresence initial={false}>
              {phase >= 1 && (
                <m.p
                  key={`tool-${run}`}
                  {...pop}
                  className="inline-flex items-center gap-2 self-start rounded-full border border-white/16 px-3 py-1.5 font-mono text-[12.5px] text-marketing-dark-trust"
                >
                  {phase === 1 ? (
                    <span
                      aria-hidden="true"
                      className="mk-spin size-[11px] rounded-full border-2 border-white/25 border-t-primary"
                    />
                  ) : (
                    <Check
                      aria-hidden="true"
                      strokeWidth={3}
                      className="size-[13px] text-positive"
                    />
                  )}
                  {SCENE_TOOLS[sceneId]}
                </m.p>
              )}
              {phase >= 3 && (
                <m.p
                  key={`reply-${run}`}
                  {...pop}
                  className="max-w-[92%] self-start rounded-[18px] rounded-bl-[6px] bg-white/8 px-4 py-3 text-base leading-normal text-marketing-cream"
                >
                  {replies[sceneId]}
                </m.p>
              )}
            </AnimatePresence>
          </div>

          <div className="border-t border-white/10 pt-3.5">
            <p className="mb-2 text-xs text-marketing-dark-dim">
              {t("trySaying")}
            </p>
            <div className="flex flex-wrap gap-2">
              {SCENE_IDS.map((id, index) => {
                const selected = index === scene;
                return (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => play(index)}
                    className={cn(
                      "h-11 rounded-full border px-3.5 text-sm font-medium transition-colors duration-150",
                      selected
                        ? "border-transparent bg-primary text-primary-foreground"
                        : "border-white/22 text-marketing-cream hover:bg-white/8",
                    )}
                  >
                    {t(`scenes.${id}.label`)}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        <div className="flex flex-col bg-card text-card-foreground">
          <div className="flex items-baseline justify-between gap-3 border-b px-5 py-4">
            <div>
              <p className="text-base font-semibold">{td("groupName")}</p>
              <p className="mt-0.5 text-[12.5px] text-muted-foreground">
                {td("groupMeta", {
                  count: PERSON_IDS.length,
                  currency: CURRENCY,
                })}
              </p>
            </div>
            <p className="text-[13px] text-muted-foreground tabular-nums">
              {td("totalSpent", { amount: money(ledger.spent) })}
            </p>
          </div>

          <ul className="h-[156px] overflow-hidden">
            {ledger.entries.slice(0, 3).map((entry, index) => {
              const before = previous.entries.find(
                (other) => other.id === entry.id,
              );
              const isNew = fresh && index === 0 && !before;
              const changed =
                fresh && Boolean(before) && before?.amount !== entry.amount;
              return (
                <m.li
                  key={`${entry.id}-${isNew ? run : "at-rest"}`}
                  initial={isNew ? { opacity: 0, y: -14 } : false}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: 0.55, ease: EASE }}
                  className="relative flex h-[52px] items-center justify-between gap-3 border-b border-marketing-row px-5"
                >
                  {(isNew || changed) && <Flash id={`${entry.id}-${run}`} />}
                  <div className="relative min-w-0">
                    <p className="truncate text-[14.5px] font-medium">
                      {t(`entries.${entry.id}`)}
                    </p>
                    <p className="mt-px text-xs text-muted-foreground">
                      {entryMeta(entry)}
                    </p>
                  </div>
                  <p className="relative text-[15px] font-semibold tabular-nums">
                    {money(entry.amount)}
                  </p>
                </m.li>
              );
            })}
          </ul>

          <p className="border-t px-5 pt-3 pb-1.5 text-[11.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
            {td("balancesTitle")}
          </p>
          <ul>
            {PERSON_IDS.map((id) => {
              const net = ledger.balances[id];
              const positive = net > 0n;
              const negative = net < 0n;
              const changed = fresh && previous.balances[id] !== net;
              return (
                <li
                  key={id}
                  className="relative flex items-center gap-2.5 px-5 py-2"
                >
                  {changed && <Flash id={`${id}-${run}`} />}
                  <span className="relative flex size-[30px] shrink-0 items-center justify-center rounded-full bg-secondary text-[11px] font-semibold text-secondary-foreground">
                    {PERSON_INITIALS[id]}
                  </span>
                  <p className="relative min-w-0 flex-1 truncate text-[14.5px] font-medium">
                    {id === YOU ? t("you", { name: nameOf(id) }) : nameOf(id)}
                  </p>
                  <div
                    className={cn(
                      "relative text-right",
                      positive && "text-positive-ink",
                      negative && "text-negative-ink",
                      !positive && !negative && "text-neutral-balance-ink",
                    )}
                  >
                    <p className="inline-flex items-center gap-1 text-[15px] font-semibold tabular-nums">
                      {positive && (
                        <ArrowUpRight aria-hidden="true" className="size-3.5" />
                      )}
                      {negative && (
                        <ArrowDownLeft
                          aria-hidden="true"
                          className="size-3.5"
                        />
                      )}
                      {money(net < 0n ? -net : net)}
                    </p>
                    <p className="text-[11.5px]">
                      {positive
                        ? td("getsBack")
                        : negative
                          ? td("owes")
                          : td("settledUp")}
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="relative mt-auto min-h-[104px] border-t bg-marketing-soft px-5 pt-3 pb-3.5">
            {(asked ||
              (fresh &&
                previous.transfers.length !== ledger.transfers.length)) && (
              <Flash id={`plan-${run}`} />
            )}
            <p className="relative text-[13px] font-semibold">
              {ledger.transfers.length > 0
                ? td("settledIn", { count: ledger.transfers.length })
                : td("everyoneSettled")}
            </p>
            <ul className="relative mt-1.5 space-y-0.5 text-[13.5px] text-muted-foreground tabular-nums">
              {ledger.transfers.map((transfer) => (
                <li key={`${transfer.from}-${transfer.to}`}>
                  {td("transfer", {
                    from: nameOf(transfer.from),
                    to: nameOf(transfer.to),
                    amount: money(transfer.amount),
                  })}
                </li>
              ))}
            </ul>
          </div>
        </div>

        {/* A share, on its way from what was said to where it is written
            down: the dot of the mark, which is what was spent. */}
        {phase === 2 && scene > 0 && run > 0 && (
          <span
            key={`share-${run}`}
            aria-hidden="true"
            className="mk-fly pointer-events-none absolute z-10 size-4 rounded-full bg-primary shadow-[0_0_0_6px_oklch(0.712_0.168_30_/_0.25)]"
          />
        )}
      </div>
      <figcaption className="mt-3.5 text-center text-[13px] leading-normal text-pretty text-marketing-dark-dim">
        {t("caption")}
      </figcaption>
    </figure>
  );
}

/**
 * A wash that fades off a row whose figure has just changed.
 *
 * The figure itself does not move — a number that slides while it is being
 * read is worse than one that simply changes — so what says "this one" is the
 * ground behind it.
 */
function Flash({ id }: { id: string }) {
  return (
    <m.span
      key={id}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 bg-primary/20"
      initial={{ opacity: 1 }}
      animate={{ opacity: 0 }}
      transition={{ duration: 1.1, ease: "easeOut" }}
    />
  );
}
