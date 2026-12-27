"use client";

import { useEffect, useId, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { AnimatePresence } from "motion/react";
import * as m from "motion/react-m";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";

/**
 * The one address an assistant is given, and what to do with it in each of
 * the places people keep one.
 *
 * The address is this server's own, handed down from the page, so what is
 * copied is the thing to paste — a self-hosted copy shows its own. The steps
 * are `docs/ai-agents.md` in short; that page is the long form and is linked
 * from beside this.
 */

const CLIENTS = ["claude", "chatgpt", "claudeCode", "editors"] as const;
type Client = (typeof CLIENTS)[number];

/** Product names, which are the same in every language. */
const CLIENT_LABELS: Record<Client, string> = {
  claude: "Claude",
  chatgpt: "ChatGPT",
  claudeCode: "Claude Code",
  editors: "Cursor · VS Code",
};

export function ConnectPanel({ address }: { address: string }) {
  const t = useTranslations("marketing.connect.panel");
  const id = useId();
  const [client, setClient] = useState<Client>("claude");
  const [copied, setCopied] = useState(false);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(
    () => () => {
      if (timeout.current) clearTimeout(timeout.current);
    },
    [],
  );

  const copy = () => {
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(address).catch(() => undefined);
    }
    setCopied(true);
    if (timeout.current) clearTimeout(timeout.current);
    timeout.current = setTimeout(() => setCopied(false), 1800);
  };

  const snippets: Partial<Record<Client, string>> = {
    claudeCode: `claude mcp add --transport http balancia ${address}`,
    editors: `"headers": { "Authorization": "Bearer blc_…" }`,
  };
  const snippet = snippets[client];

  const move = (index: number) => {
    const next = (index + CLIENTS.length) % CLIENTS.length;
    setClient(CLIENTS[next]);
    tabs.current[next]?.focus();
  };

  return (
    <div className="overflow-hidden rounded-3xl bg-card shadow-[0_0_0_1px_oklch(0.226_0.072_319_/_0.1)]">
      <div className="border-b p-5 sm:p-6">
        <p className="text-xs font-semibold tracking-[0.06em] text-muted-foreground uppercase">
          {t("addressLabel")}
        </p>
        <div className="mt-2.5 flex items-center gap-2 rounded-[14px] bg-marketing-soft py-1.5 pr-1.5 pl-4">
          <code
            tabIndex={0}
            className="marketing-command-scroll min-w-0 flex-1 overflow-x-auto font-mono text-[14.5px] whitespace-nowrap"
          >
            {address}
          </code>
          <button
            type="button"
            onClick={copy}
            className="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-[10px] bg-marketing-plum px-3.5 text-sm font-semibold text-marketing-cream transition-transform duration-150 active:scale-[0.97]"
          >
            {copied ? (
              <Check aria-hidden="true" className="size-4" />
            ) : (
              <Copy aria-hidden="true" className="size-4" />
            )}
            <span aria-live="polite">{copied ? t("copied") : t("copy")}</span>
          </button>
        </div>
      </div>

      <div className="p-5 sm:p-6">
        <div
          role="tablist"
          aria-label={t("tabsLabel")}
          className="flex flex-wrap gap-2"
        >
          {CLIENTS.map((item, index) => {
            const selected = item === client;
            return (
              <button
                key={item}
                ref={(node) => {
                  tabs.current[index] = node;
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${item}`}
                aria-selected={selected}
                aria-controls={`${id}-panel`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setClient(item)}
                onKeyDown={(event) => {
                  if (event.key === "ArrowRight") move(index + 1);
                  if (event.key === "ArrowLeft") move(index - 1);
                }}
                className={cn(
                  "h-11 rounded-full border px-4 text-sm font-medium transition-colors duration-150",
                  selected
                    ? "border-transparent bg-marketing-plum text-marketing-cream"
                    : "border-input hover:bg-muted/60",
                )}
              >
                {CLIENT_LABELS[item]}
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-tab-${client}`}
          className="mt-5 min-h-[208px]"
        >
          <AnimatePresence initial={false} mode="wait">
            <m.div
              key={client}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              transition={{ duration: 0.2, ease: [0.23, 1, 0.32, 1] }}
            >
              <ol className="space-y-3.5">
                {(["1", "2", "3"] as const).map((step) => (
                  <li key={step} className="flex items-start gap-3 text-[15px]">
                    <span className="flex size-[26px] shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-semibold text-secondary-foreground">
                      {step}
                    </span>
                    <span className="pt-0.5 leading-normal text-pretty">
                      {t(`steps.${client}.${step}`)}
                    </span>
                  </li>
                ))}
              </ol>
              {snippet && (
                <code
                  tabIndex={0}
                  className="marketing-command-scroll mt-4 block overflow-x-auto rounded-xl bg-marketing-plum px-4 py-3 font-mono text-[13px] whitespace-nowrap text-marketing-cream"
                >
                  {snippet}
                </code>
              )}
            </m.div>
          </AnimatePresence>
        </div>
      </div>
    </div>
  );
}
