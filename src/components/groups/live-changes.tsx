"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { useOnline } from "@/components/offline/use-online";
import { Button } from "@/components/ui/button";
import { BusyLabel } from "@/components/ui/busy-label";
import { useLiveSource } from "@/components/live/live-group";
import { LivePill } from "@/components/live/live-pill";
import { listenToGroup } from "@/lib/live/listen";

/**
 * "2 changes. Show them": what somebody else did to the group while this page
 * was open.
 *
 * The page never moves by itself. A figure that changes under somebody's eyes,
 * or a row that slides away from under their finger, is worse than one that is
 * a minute old, so the reader is told and decides.
 *
 * Above it, for as long as it is true, who is adding an entry at that moment
 * (`LivePill`): both arrive on the one stream this holds.
 *
 * `mark` is what the page was rendered from, and a count belongs to a mark. So
 * nothing here has to know why the page was rendered again: whatever did it
 * brings a new mark, and the count for the old one stops applying in the same
 * paint.
 */
export function LiveChanges({
  groupId,
  mark,
  path,
}: {
  groupId: string;
  /** From `readGroupMark`; null where there is nothing to listen to. */
  mark: string | null;
  /**
   * The page's own address. The entry drawer changes the one in the bar and
   * leaves the page behind it, so any other means a form is open over it. Told
   * and not read on arrival: a drawer can be opened before the page has come.
   */
  path: string;
}) {
  return mark === null ? null : (
    <Offer groupId={groupId} mark={mark} path={path} />
  );
}

function Offer({
  groupId,
  mark,
  path,
}: {
  groupId: string;
  mark: string;
  path: string;
}) {
  const t = useTranslations("group.live");
  const router = useRouter();
  const online = useOnline();
  const pathname = usePathname();
  const [heard, setHeard] = useState({ mark, count: 0 });
  const [refreshing, startRefresh] = useTransition();
  // The mark the button was pressed on, and the one that came of it.
  const [pressed, setPressed] = useState<string | null>(null);
  const [caughtUp, setCaughtUp] = useState<string | null>(null);
  if (pressed !== null && pressed !== mark) {
    setPressed(null);
    setCaughtUp(mark);
  }
  const button = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const place = useRef<HTMLSpanElement>(null);
  const onEntries = useLiveSource();

  useEffect(
    () =>
      listenToGroup({
        groupId,
        mark,
        onCount: (count) => setHeard({ mark, count }),
        onEntries,
      }),
    [groupId, mark, onEntries],
  );

  const count = heard.mark === mark ? heard.count : 0;
  const inView = online && pathname === path;
  const offered = count > 0 && inView;

  // The button is gone once the page has caught up, and the focus with it. It
  // goes to where this stands, the start of the page, or the next Tab would
  // begin at the top of the document.
  useEffect(() => {
    if (offered || !hadFocus.current) return;
    hadFocus.current = false;
    if (document.activeElement === document.body) {
      place.current?.focus({ preventScroll: true });
    }
  }, [offered]);

  return (
    <>
      {/* In the document before there is anything to say, or it would not be
          read out; and without the number, or every change would be. After
          the button it says what became of the press, which nobody who cannot
          see the page would otherwise know. */}
      <span ref={place} tabIndex={-1} aria-live="polite" className="sr-only">
        {offered ? t("announce") : caughtUp === mark && t("upToDate")}
      </span>
      {/* Over the page and out of its flow. Above the phone's bar and the
          raised Add on it, below everything that opens over the page. */}
      <div
        data-pinned=""
        className="pointer-events-none fixed inset-x-0 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-20 flex flex-col items-center gap-2 px-4 lg:bottom-6 lg:left-(--app-sidebar-w)"
      >
        <LivePill hidden={!inView} />
        {offered && (
          <Button
            ref={button}
            data-state="open"
            aria-busy={refreshing}
            className="pointer-events-auto motion-desk-dialog rounded-full shadow-lg"
            onClick={() => {
              // Not `disabled` meanwhile, which would drop the focus.
              if (refreshing) return;
              hadFocus.current = document.activeElement === button.current;
              setPressed(mark);
              startRefresh(() => router.refresh());
            }}
          >
            <BusyLabel
              busy={refreshing}
              icon={<RefreshCw aria-hidden="true" />}
            >
              {t("show", { count })}
            </BusyLabel>
          </Button>
        )}
      </div>
    </>
  );
}
