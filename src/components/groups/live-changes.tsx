"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";
import { useOnline } from "@/components/offline/use-online";
import { Button } from "@/components/ui/button";
import { BusyLabel } from "@/components/ui/busy-label";
import { listenToGroup } from "@/lib/live/listen";

/**
 * "2 changes. Show them": what somebody else did to the group while this page
 * was open.
 *
 * The page never moves by itself. A figure that changes under somebody's eyes,
 * or a row that slides away from under their finger, is worse than one that is
 * a minute old, so the reader is told and decides.
 *
 * `mark` is what the page was rendered from, and a count belongs to a mark. So
 * nothing here has to know why the page was rendered again: whatever did it
 * brings a new mark, and the count for the old one stops applying in the same
 * paint.
 */
export function LiveChanges({
  groupId,
  mark,
}: {
  groupId: string;
  /** From `readGroupMark`; null where there is nothing to listen to. */
  mark: string | null;
}) {
  return mark === null ? null : <Offer groupId={groupId} mark={mark} />;
}

function Offer({ groupId, mark }: { groupId: string; mark: string }) {
  const t = useTranslations("group.live");
  const router = useRouter();
  const online = useOnline();
  const pathname = usePathname();
  // The entry drawer changes the address and leaves this page behind it, so
  // an address other than the page's own means a form is open over it.
  const [own] = useState(pathname);
  const [heard, setHeard] = useState({ mark, count: 0 });
  const [refreshing, startRefresh] = useTransition();
  const button = useRef<HTMLButtonElement>(null);
  const hadFocus = useRef(false);
  const place = useRef<HTMLSpanElement>(null);

  useEffect(
    () =>
      listenToGroup({
        groupId,
        mark,
        onCount: (count) => setHeard({ mark, count }),
      }),
    [groupId, mark],
  );

  const count = heard.mark === mark ? heard.count : 0;
  const offered = count > 0 && online && pathname === own;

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
          read out; and without the number, or every change would be. */}
      <span ref={place} tabIndex={-1} aria-live="polite" className="sr-only">
        {offered && t("announce")}
      </span>
      {offered && (
        /* Over the page and out of its flow. Above the phone's bar and the
           raised Add on it, below everything that opens over the page. */
        <div className="pointer-events-none fixed inset-x-0 bottom-[calc(7rem+env(safe-area-inset-bottom))] z-20 flex justify-center px-4 lg:bottom-6 lg:left-(--app-sidebar-w)">
          <Button
            ref={button}
            data-state="open"
            aria-busy={refreshing}
            className="pointer-events-auto motion-desk-dialog rounded-full shadow-lg"
            onClick={() => {
              // Not `disabled` meanwhile, which would drop the focus.
              if (refreshing) return;
              hadFocus.current = document.activeElement === button.current;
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
        </div>
      )}
    </>
  );
}
