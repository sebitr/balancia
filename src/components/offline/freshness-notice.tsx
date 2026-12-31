"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { History, WifiOff } from "lucide-react";
import { useDateFormatter } from "@/i18n/format-context";
import { wasSavedCopy } from "@/lib/pwa/saved-copy";
import { useOnline } from "./use-online";

/** The first wait after a try that found no server, and the longest. */
const RETRY_MS = 10_000;
const RETRY_AT_MOST_MS = 60_000;

/**
 * The line above a screen whose numbers may not be the current ones.
 *
 * There are two ways to be looking at one. The service worker served its copy
 * of the page, because the server did not answer in five seconds: the line
 * dates the copy, and the screen is asked for again as soon as there is a
 * server to ask. Or the network went while the screen was open, and what is on
 * it is from before that.
 *
 * `drawnAt` is written into the page by the server that drew it. It dates the
 * copy, and a new one arriving is how a refresh is known to have landed.
 *
 * What has been typed and not sent is `PendingStrip`'s to say, not this one's.
 */
export function FreshnessNotice({ drawnAt }: { drawnAt: string }) {
  const t = useTranslations("pwa");
  const dates = useDateFormatter();
  const router = useRouter();
  const online = useOnline();
  const [copy, setCopy] = useState<string | null>(null);
  const saved = copy === drawnAt;

  useEffect(() => {
    let live = true;
    void wasSavedCopy().then((yes) => {
      if (live && yes) setCopy(drawnAt);
    });
    return () => {
      live = false;
    };
    // Once, about the page that was loaded. A refresh draws a new `drawnAt`
    // and is never a copy, and the worker answers only the first question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!saved) return;
    let live = true;
    let asking = false;
    let wait = RETRY_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const attempt = async () => {
      if (asking) return;
      asking = true;
      clearTimeout(timer);
      // Asked first, because a refresh that finds no server falls back to
      // loading the page, which the worker answers with this same copy.
      const reached = await serverAnswers();
      asking = false;
      if (!live) return;
      if (reached) router.refresh();
      timer = setTimeout(() => void attempt(), wait);
      wait = Math.min(wait * 2, RETRY_AT_MOST_MS);
    };
    const now = () => void attempt();

    now();
    window.addEventListener("online", now);
    return () => {
      live = false;
      clearTimeout(timer);
      window.removeEventListener("online", now);
    };
  }, [saved, router]);

  if (!saved && online) return null;
  const Icon = saved ? History : WifiOff;

  return (
    <p
      role="status"
      className="flex items-center gap-2.5 rounded-xl border bg-muted/50 px-3 py-2.5 text-sm text-pretty text-muted-foreground"
    >
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      {saved
        ? t("savedCopy", { when: momentOf(drawnAt, dates) })
        : t("offline")}
    </p>
  );
}

/** The time, and the day too when it was not today, by the reader's clock. */
function momentOf(
  iso: string,
  dates: ReturnType<typeof useDateFormatter>,
): string {
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  return new Date(iso).toDateString() === new Date().toDateString()
    ? dates.clock(iso, timeZone)
    : dates.at(iso, { time: "short", timeZone });
}

/**
 * Whether Balancia itself answers. The body is read as well as the status: a
 * hotel's login page answers 200 for every address there is.
 */
async function serverAnswers(): Promise<boolean> {
  try {
    const response = await fetch("/api/health/live", {
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
    const body: unknown = await response.json();
    return (
      response.ok &&
      typeof body === "object" &&
      body !== null &&
      "status" in body &&
      body.status === "ok"
    );
  } catch {
    return false;
  }
}
