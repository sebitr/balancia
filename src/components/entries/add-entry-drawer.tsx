"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { DESK_QUERY } from "@/components/ui/use-desk-width";
import { listQuery, withQuery } from "@/components/expenses/list-query";
import { AddEntryForm, type AddEntryFormProps } from "./add-entry-form";
import { draftFields, type EntryDraftFields } from "./draft-fields";
import {
  personReturnOf,
  RESUME_PARAM,
  repeatsOf,
  sheetOf,
  typeOf,
} from "./drawer-fragment";
import { ENTRY_DESK, ENTRY_SHEET_CLASS, openOnAmount } from "./entry-sheet";
import { settleIntentOf, settlePrefill } from "./settle-intent";
import { useFragmentParams } from "./use-fragment-params";
import { loadDraft } from "@/lib/offline/drafts";
import { useDeviceActor } from "@/components/offline/device-actor";

/**
 * The add-entry screen, as a drawer over the group it belongs to.
 *
 * Adding an expense is something you do *to* a group, not a place you go, and
 * a full-height drawer says so: the group stays on screen behind it, dimmed,
 * and dismissing gets you back to exactly what you were looking at. It also
 * removes the two pieces of furniture a route came with — the app header and
 * the tab bar — neither of which has anything to offer while a form is open.
 *
 * The drawer stops short of the top edge rather than filling the screen. That
 * strip of group showing above it is what makes it read as a layer that can be
 * pushed away, and the swipe that pushes it away is the sheet's own.
 *
 * Whatever the link that opened it had to say — a debt to open on, a draft to
 * put back, a sheet to raise, the list to hand on to — is in the URL's
 * fragment, and this is the one component that reads it. `drawer-fragment.ts`
 * says why it is a fragment and not a query.
 */

/**
 * How long the sheet takes to leave: `motion-sheet`'s way out, in `globals.css`.
 *
 * A route change that still has somewhere to go back to waits for it. Popping
 * the route the moment the drawer is dismissed would unmount it mid-animation,
 * and the drawer would vanish rather than slide away. An entry that is gone is
 * the exception, and the reason is below.
 */
const EXIT_MS = 260;

/**
 * Why the drawer is leaving, and where that leaves the reader.
 *
 * One value rather than a flag and a destination beside it, so a departure
 * cannot be half-described: an entry that has gone always knows where the
 * reader should be instead, whether that is the screen it moved to or the
 * group it was removed from.
 */
type Exit =
  | { readonly kind: "dismiss" }
  | { readonly kind: "saved" }
  | { readonly kind: "gone"; readonly to: string };

type OpenChange = Parameters<
  NonNullable<React.ComponentProps<typeof Sheet>["onOpenChange"]>
>[1];

/** The two ways out that are not a decision to leave. */
function staysOpen(
  { reason, event }: OpenChange,
  /** The form holds work that no draft keeps. */
  unkept: boolean,
): boolean {
  // A field that closes itself on Esc takes the key, and the dialog stays: the
  // split's new-person name, which is on the dialog itself on a desk rather
  // than in a sheet above it.
  if (reason === "escape-key") {
    return (
      event.target instanceof Element &&
      event.target.closest("[data-own-escape]") !== null
    );
  }
  // On a desk, a click beside the dialog does not close it over work that no
  // draft keeps. A new expense goes as its draft and can go on any click; an
  // edit or a repayment would be gone without a word, and a pointer drifting
  // off a 720px dialog is not a decision to drop it. Esc, ✕ and Cancel still
  // close — those are. A phone's sheet is pushed away on purpose, by a swipe
  // or a tap above it, and keeps doing so.
  return (
    reason === "outside-press" &&
    unkept &&
    window.matchMedia(DESK_QUERY).matches
  );
}

export function AddEntryDrawer({
  dismissTo,
  ...form
}: Omit<
  AddEntryFormProps,
  "draft" | "prefill" | "openSheet" | "startRepeating" | "startType"
> & {
  /**
   * Where leaving leads — saved or dismissed, it is the same way out.
   *
   * `back` pops the intercepted route, returning to whatever the drawer opened
   * over. `group` is for the standalone route, arrived at by a link or a
   * refresh, where there is no such thing behind to go back to; `recurring`
   * is the same for a recurring expense being changed, whose list is the
   * screen it was opened from. A link from a person's page says so in its
   * fragment, and then `group` leads back to the person; see `PERSON_PARAM`.
   *
   * Saving used to push `/groups/<id>` instead of popping, on the grounds that
   * "back to group" should mean the group. It left `/expenses/new` sitting in
   * the history behind it, so the next back gesture — which on a phone is how
   * you leave anything — reopened the form over the group.
   */
  dismissTo: "back" | "group" | "recurring";
}) {
  const router = useRouter();
  /*
   * What the link said, off the URL's fragment; null for the first render,
   * when the URL may still be the previous screen's. The form is not mounted
   * until it is known, because it seeds itself once. See the hook.
   *
   * Among it are the filters of the list the reader came from, which the edit
   * drawer was opened carrying and which the screen it hands them on to must
   * carry too. The drawer is the one that knows them. The form below builds a
   * path to a row in another table — an id it has just been given — and has no
   * business knowing which list somebody was reading when they opened it; and
   * the route above cannot see a fragment at all.
   */
  const params = useFragmentParams();
  const person = params === null ? null : personReturnOf(params);
  const [exit, setExit] = useState<Exit | null>(null);
  /*
   * How many times the reader has asked for the entry again, as the form's key.
   *
   * The form seeds every field once, at mount, so that a re-render never
   * rewrites what somebody is typing — which is also why a new key is the one
   * way to start it over. An edit refused because somebody else saved first is
   * what asks: see `onReload` on the form.
   */
  const [reloads, setReloads] = useState(0);
  /*
   * Whether the form holds something closing would lose — a changed entry, a
   * changed rule, a repayment being typed — which no draft keeps. See
   * `onUnkeptChange` on the form.
   */
  const [unkept, setUnkept] = useState(false);

  useEffect(() => {
    if (exit === null) return;

    const leave = () => {
      // `gone` overrides `dismissTo` on purpose. Back is only ever a way out
      // while what is behind still exists, and an entry that was deleted — or
      // moved to the other table by a change of type — takes its detail screen
      // with it. Popping onto it would land the reader on a 404.
      //
      // It replaces rather than pushes, too. This URL edits an entry that is
      // no longer there, so it is not a place to return to: leaving it in the
      // stack only puts a removed entry between the reader and the screen they
      // were actually browsing.
      if (exit.kind === "gone") {
        router.replace(exit.to);
      } else if (dismissTo === "back") {
        router.back();
      } else if (dismissTo === "recurring") {
        router.push(`/groups/${form.groupId}/recurring`);
      } else if (person) {
        // Replaced, where the group is pushed: the person is the screen just
        // before this one, and a pushed second copy of it would leave the form
        // between the two for the next Back to reopen.
        router.replace(person);
      } else {
        router.push(`/groups/${form.groupId}`);
      }
      // After the navigation, not before it: what is now stale is the group
      // behind, and refreshing while still on `/expenses/new` would only
      // refetch the drawer's own route. With no network there is nothing to
      // fetch — the entry is queued, and the flush refreshes once it lands.
      if (exit.kind !== "dismiss" && navigator.onLine) router.refresh();
    };

    // An entry that is gone cannot wait for the animation.
    //
    // Every Server Action re-renders the page it was called from, and the page
    // this one was called from is `/expenses/<id>/edit`, whose whole job is to
    // load the entry that has just been removed. That re-render is already on
    // its way back when the action resolves, so a departure held for the
    // slide-out arrives after it: the route answers 404, the reader lands on
    // the not-found screen, and the only way on from there is the homepage.
    //
    // Leaving in the same turn wins that race by construction rather than by
    // luck. A navigation dispatched while a Server Action is still in flight
    // marks it discarded, so its state is never applied, and Next re-runs the
    // revalidation it asked for once the navigation has landed. What it costs
    // is the slide-out — which had nothing to slide back onto.
    if (exit.kind === "gone") {
      leave();
      return;
    }

    const timer = setTimeout(leave, EXIT_MS);
    return () => clearTimeout(timer);
  }, [exit, dismissTo, person, form.groupId, router]);

  /*
   * The group's half-written entry, read before the form mounts.
   *
   * The form seeds its fields from it, so it has to be in hand by the first
   * render rather than applied a frame later — a drawer that appears empty
   * and then fills itself reads as two screens. `undefined` is "still
   * looking", and the drawer holds its body back for that one IndexedDB get.
   *
   * Only when the reader asked to resume, which is what the draft row on the
   * group screen links to. Every other way in renders immediately: waiting on
   * storage before showing a form nobody asked to restore would make the
   * ordinary case pay for the rare one.
   */
  const resuming =
    params !== null &&
    params.get(RESUME_PARAM) === "1" &&
    !form.editing &&
    !form.rule;
  const [stored, setStored] = useState<EntryDraftFields | null | undefined>(
    undefined,
  );
  const memberKey = form.members.map((member) => member.id).join(",");
  // Only the reader's own draft comes back; see `loadDraft`.
  const actor = useDeviceActor();
  useEffect(() => {
    if (!resuming) return;
    let cancelled = false;
    const reading = actor ? loadDraft(actor) : Promise.resolve(null);
    void reading.then((found) => {
      if (cancelled) return;
      setStored(found ? draftFields(found.fields, memberKey.split(",")) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [resuming, actor, memberKey]);
  // Seeded into the form, or `undefined` for as long as that is unknown: until
  // the fragment has been read, and then — only when it asks for the draft —
  // until the store has answered.
  const draft: EntryDraftFields | null | undefined =
    params === null ? undefined : resuming ? stored : null;

  /*
   * The debt a link named, if it named one. Priced here, from the balances the
   * route loaded, and not from the link — see `settlePrefill` for why the link
   * carries no amount.
   */
  const intent = params === null ? null : settleIntentOf(params);
  const prefill = intent ? settlePrefill(intent, form.outstanding) : undefined;
  const openSheet = params === null ? undefined : sheetOf(params);
  // The Recurring screen's way in: the same form, facing the other way.
  const startRepeating = params !== null && repeatsOf(params);
  // Settle up's: the Repayment tab, nobody picked. A stated debt says more
  // and wins, which the form sees to.
  const startType = params === null ? undefined : typeOf(params);
  const filters = params === null ? "" : listQuery(params);

  return (
    <Sheet
      open={exit === null}
      onOpenChange={(open, change) => {
        if (open) return;
        if (staysOpen(change, unkept)) return change.cancel();
        setExit({ kind: "dismiss" });
      }}
    >
      <SheetContent
        side="bottom"
        showCloseButton={false}
        // A dialog from `lg`: see `ENTRY_SHEET_CLASS`. Esc closes it as it
        // closes the sheet, through the same dismissal — and what was typed
        // is the draft either way, written as the fields settle rather than
        // on the way out (see `draftable` on the form).
        desk={ENTRY_DESK}
        className={ENTRY_SHEET_CLASS}
        openOn={openOnAmount}
      >
        {draft !== undefined && (
          <AddEntryForm
            key={reloads}
            {...form}
            draft={draft}
            prefill={prefill}
            startRepeating={startRepeating}
            startType={startType}
            // What the link asked for belongs to the first look. A reload is
            // for reading the entry as it now stands, not for replaying it.
            openSheet={reloads === 0 ? openSheet : undefined}
            onReload={() => setReloads((count) => count + 1)}
            onClose={() => setExit({ kind: "dismiss" })}
            onUnkeptChange={setUnkept}
            // A saved entry leaves the same way a dismissed one does — the
            // confirmation is a toast, which outlives the drawer.
            onSaved={() => setExit({ kind: "saved" })}
            // A conversion knows the screen the entry moved to and that is where
            // the reader goes; a deletion has no such screen, and the group is
            // the nearest thing to where the entry used to be.
            //
            // The filters go with it. Changing an expense into a repayment moves
            // the entry to another table and so to another detail screen, and
            // that screen is where the reader presses Back — onto a list which,
            // without this, had forgotten what it was showing and where in it
            // they were. A deletion goes to the group instead, which is not a
            // list and has no filters to keep.
            onRemoved={(to) =>
              setExit({
                kind: "gone",
                to: to ? withQuery(to, filters) : `/groups/${form.groupId}`,
              })
            }
          />
        )}
      </SheetContent>
    </Sheet>
  );
}
