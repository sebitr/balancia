"use client";

import { useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useFormatter, useTranslations } from "next-intl";
import { Plus } from "lucide-react";
import { toast } from "sonner";
import {
  RemindButton,
  RemindDialog,
} from "@/components/reminders/remind-button";
import { toastUndoable } from "@/components/ui/sonner";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
import { useDeskWidth } from "@/components/ui/use-desk-width";
import {
  removeParticipantAction,
  restoreParticipantAction,
} from "@/modules/groups/actions";
import type { RemindRecipient } from "@/modules/reminders/types";
import { hasJoined } from "./access";
import { AddPersonRow } from "./add-person-row";
import { contributionOf, scaleOf } from "./contribution";
import { PeopleHeadline } from "./people-headline";
import type { LedgerFigures, PeopleLedger } from "./people-ledger";
import { hasActions, PeopleTable } from "./people-table";
import {
  openings,
  PersonRow,
  type PanelProps,
  type PersonEntry,
} from "./person-row";

/**
 * The People screen: who owes the reader, then everybody, in two lists.
 *
 * The lists are the people who can see the group and the people who cannot
 * yet. Both share the expenses and both carry a balance, so both are drawn the
 * same way, against one scale; what differs is what each needs from the
 * reader. Somebody in the group who owes gets a reminder, somebody who is not
 * in it gets a way in, and the group's own link closes the second list because
 * it is the way in for all of them at once. When nobody is left outside, the
 * second list is gone and the link stands on its own, quietly.
 *
 * The screen's shared state lives here rather than in the rows — which row is
 * open, and which freshly-created link is on screen. Both are exclusive by
 * nature: an accordion has one open panel, and a one-time link that stayed
 * visible while you went to read someone else's row would be a link left lying
 * around. Opening any row therefore closes the previous one and drops the
 * reveal.
 *
 * Removal is owned here too, because its confirmation and its undo both belong
 * to the screen rather than to the row that is about to disappear, and so is
 * the reminder a person's own menu opens, because that menu closes for it.
 *
 * Two renderers, one screen. Below `lg` the people are an accordion; from `lg`
 * up they are `PeopleTable`, whose row menu opens the same panel the accordion
 * opens under a row. Both read the state kept here, so a link made in one is
 * the link revealed in the other. Both are in the server's HTML, with CSS
 * showing one, because the server cannot know the width; from the first render
 * that can, only the one on screen is mounted — two open panels for one person
 * would be two forms writing the same name.
 */

const CARD = "overflow-hidden rounded-xl bg-card ring-1 ring-border";

const NOTHING: LedgerFigures = { paid: "0", share: "0", repaid: "0" };

export interface PersonView {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly isOwner: boolean;
  /** `account` signs in, `link` holds a live invite, `none` has neither. */
  readonly access: "account" | "link" | "none";
  /**
   * Picked from the inviter's groups and asked in the app, not answered yet.
   * Still `none` above — nothing opens the seat until that account accepts.
   */
  readonly awaitingAnswer?: boolean;
  readonly link: {
    readonly createdAt: string;
    readonly expiresAt: string | null;
    readonly lastUsedAt: string | null;
    /** Ran out, by the server's clock, so both sides of hydration agree. */
    readonly expired?: boolean;
  } | null;
  /**
   * A guest who has saved how to be paid back. Said only to a reader who can
   * end their access, because ending it deletes that for good.
   */
  readonly savedPayouts?: boolean;
  /** The recurring expenses that stop once they are out; see `seriesStop`. */
  readonly recurring?: readonly string[];
  /**
   * What this person is not square in, per currency, in minor units. The
   * engine's sign convention: negative means they owe the group.
   */
  readonly balances: readonly { minorUnits: string; currency: string }[];
}

export function PeopleCard({
  groupId,
  groupName,
  archived,
  people,
  viewerId,
  canManage,
  canInvite,
  canRemove,
  canEmail = true,
  canLeave,
  ledger = null,
  recipients = [],
  senderName = "",
  now,
  groupLink = null,
}: {
  groupId: string;
  /** Named by the confirmation to leave, and by the toast after it. */
  groupName: string;
  /** An archived group takes no changes, leaving included. */
  archived: boolean;
  people: readonly PersonView[];
  /** The reader's own participant row, so their row can offer what only they may do. */
  viewerId: string | null;
  canManage: boolean;
  canInvite: boolean;
  /** False for a guest, who is shown no address and so may set none. */
  canEmail?: boolean;
  canRemove: boolean;
  /** Whether the reader may take themselves out — a member, not the owner. */
  canLeave: boolean;
  /** What everyone paid, was repaid and had as their share. */
  ledger?: PeopleLedger | null;
  /** Whoever owes the reader, for the headline and for Remind. */
  recipients?: readonly RemindRecipient[];
  /** The reader's own name, which a reminder is signed with. */
  senderName?: string;
  /** The server's clock, for how long ago a reminder went out. */
  now?: string;
  /** The group's link, for a reader who may hand it out; see `GroupLinkRow`. */
  groupLink?: React.ReactNode;
}) {
  const router = useRouter();
  const t = useTranslations("membersPage");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const [openId, setOpenId] = useState<string | null>(null);
  const [reveal, setReveal] = useState<{ id: string; url: string } | null>(
    null,
  );
  const [adding, setAdding] = useState(false);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  /** Whoever is being reminded from their menu, kept while the sheet closes. */
  const [reminding, setReminding] = useState<{
    recipient: RemindRecipient;
    open: boolean;
  } | null>(null);
  const desk = useDeskWidth();
  const headlineId = useId();
  const notYetId = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  /** Whose menu a removal was asked from, for focus to go back to. */
  const askedFrom = useRef<string | null>(null);

  const open = (id: string | null) => {
    setOpenId(id);
    setReveal(null);
  };

  const toggle = (id: string) => {
    open(openId === id ? null : id);
    setAdding(false);
  };

  /** Lands straight on the one-time reveal for someone just added. */
  const openWithLink = (id: string, url: string) => {
    setAdding(false);
    setOpenId(id);
    setReveal({ id, url });
  };

  const confirming = people.find((person) => person.id === confirmId) ?? null;

  const onRemove = async (person: PersonView) => {
    setPending(true);
    try {
      const result = await removeParticipantAction(groupId, person.id);
      if (!result.ok) {
        toast.error(result.error ?? t("removeFailed"));
        return;
      }
      setConfirmId(null);
      if (openId === person.id) open(null);
      router.refresh();
      toastUndoable(t("removed", { name: person.name }), {
        label: tCommon("undo"),
        onUndo: () => onRestore(person),
      });
    } finally {
      setPending(false);
    }
  };

  const onRestore = async (person: PersonView) => {
    const result = await restoreParticipantAction(groupId, person.id);
    if (!result.ok) {
      toast.error(result.error ?? t("restoreFailed"));
      return;
    }
    router.refresh();
    toast.success(t("restored", { name: person.name }));
  };

  const entries: PersonEntry[] = people.map((person) => {
    const isSelf = person.id === viewerId;
    const figures = ledger?.figures[person.id] ?? NOTHING;
    const position = person.balances.find(
      ({ currency }) => currency === ledger?.currency,
    );
    return {
      person,
      isSelf,
      may: openings(person, {
        isSelf,
        manage: canManage,
        email: canEmail,
        invite: canInvite,
        remove: canRemove,
        leave: canLeave,
      }),
      reminder:
        recipients.find(({ participantId }) => participantId === person.id) ??
        null,
      figures,
      contribution: contributionOf(
        BigInt(figures.share),
        BigInt(position?.minorUnits ?? "0"),
      ),
    };
  });
  const scale = scaleOf(entries.map(({ contribution }) => contribution));
  const inGroup = entries.filter(({ person }) => hasJoined(person));
  const notYet = entries.filter(({ person }) => !hasJoined(person));
  const currency = ledger?.currency ?? null;

  const panelFor = (entry: PersonEntry, remind: boolean): PanelProps => {
    const { person, may, reminder } = entry;
    return {
      groupId,
      groupName,
      archived,
      person,
      may,
      people,
      viewerId,
      revealUrl: reveal?.id === person.id ? reveal.url : null,
      onReveal: (url) => setReveal({ id: person.id, url }),
      onDismissReveal: () => setReveal(null),
      onAskRemove: () => {
        // At the desk the menu closes for the confirmation, which takes the
        // screen; the person's row and its menu button stay behind it.
        if (desk) {
          askedFrom.current = person.id;
          open(null);
        }
        setConfirmId(person.id);
      },
      remind:
        remind && reminder
          ? {
              recipient: reminder,
              onOpen: () => {
                if (desk) open(null);
                setReminding({ recipient: reminder, open: true });
              },
            }
          : null,
    };
  };

  const openAdd = () => {
    setAdding(true);
    open(null);
  };
  const closeAdd = () => {
    setAdding(false);
    addButton.current?.focus();
  };

  const list = (label: string, of: readonly PersonEntry[], headed: boolean) => (
    <>
      {desk !== true && (
        <ul aria-label={label} className="lg:hidden">
          {of.map((entry) => (
            <PersonRow
              key={entry.person.id}
              entry={entry}
              currency={currency}
              scale={scale}
              isOpen={openId === entry.person.id}
              onToggle={() => toggle(entry.person.id)}
              panel={panelFor(entry, true)}
            />
          ))}
        </ul>
      )}
      {desk !== false && (
        <div className="hidden lg:block">
          <PeopleTable
            label={label}
            headed={headed}
            entries={of}
            currency={currency}
            scale={scale}
            actions={entries.some(hasActions)}
            groupId={groupId}
            groupName={groupName}
            archived={archived}
            senderName={senderName}
            now={now}
            openId={openId}
            onOpenChange={open}
            onLink={openWithLink}
            panelFor={panelFor}
          />
        </div>
      )}
    </>
  );

  const remindAll = {
    groupId,
    groupName,
    senderName,
    recipients,
    now,
    label:
      recipients.length === 2 && recipients.every(({ locked }) => !locked)
        ? t("remindBoth")
        : undefined,
  };

  return (
    <>
      <div className="flex min-h-11 items-center justify-between gap-3 lg:contents">
        {/* From `lg` the lit tab says it; kept for a screen reader. */}
        <h1 className="font-heading text-2xl font-semibold tracking-tight lg:sr-only">
          {t("title")}
        </h1>
        {canManage && desk !== true && (
          <Button
            ref={addButton}
            variant="outline"
            aria-label={t("addSomeone")}
            aria-expanded={adding}
            className="rounded-xl lg:hidden"
            onClick={openAdd}
          >
            <Plus aria-hidden="true" />
            {t("add")}
          </Button>
        )}
      </div>

      <section aria-labelledby={headlineId} className={CARD}>
        <div className="flex flex-wrap items-center gap-3 px-4 py-3.5 lg:py-4 lg:pl-5">
          <PeopleHeadline
            id={headlineId}
            people={people}
            viewerId={viewerId}
            recipients={recipients}
            ledger={ledger}
          />
          {canManage && desk !== false && (
            <Button
              ref={desk ? addButton : undefined}
              variant="outline"
              size="lg"
              aria-expanded={adding}
              className="hidden rounded-xl px-3.5 lg:inline-flex"
              onClick={openAdd}
            >
              <Plus aria-hidden="true" />
              {t("addSomeone")}
            </Button>
          )}
          {/* The one filled button on the screen, at the desk. A phone has its
              filled one already, in the bar at the foot of the screen. */}
          {recipients.length > 0 && desk !== true && (
            <RemindButton {...remindAll} className="h-11 lg:hidden" />
          )}
          {recipients.length > 0 && desk !== false && (
            <RemindButton
              {...remindAll}
              variant="default"
              className="hidden lg:inline-flex"
            />
          )}
        </div>

        {adding && (
          <div className="border-t">
            <AddPersonRow
              groupId={groupId}
              onClose={closeAdd}
              onAdded={openWithLink}
              canInvite={canInvite}
              canRemove={canRemove}
              canEmail={canEmail}
            />
          </div>
        )}

        <h3 className="border-y bg-wash-1 px-4 py-2 text-xs font-medium text-muted-foreground lg:hidden">
          {t("inGroup")}
        </h3>
        {list(t("inGroup"), inGroup, true)}
      </section>

      {notYet.length > 0 ? (
        <section aria-labelledby={notYetId} className={CARD}>
          <div className="flex flex-col gap-0.5 border-b px-4 py-3.5 lg:px-5">
            <h2 id={notYetId} className="text-base font-semibold">
              {t("notYet")}
            </h2>
            <p className="text-sm text-pretty text-muted-foreground">
              {t("notYetHint")}
            </p>
          </div>
          {list(t("notYet"), notYet, false)}
          {groupLink && <div className="border-t bg-wash-1">{groupLink}</div>}
        </section>
      ) : (
        groupLink && <section className={CARD}>{groupLink}</section>
      )}

      {reminding && (
        <RemindDialog
          groupId={groupId}
          groupName={groupName}
          senderName={senderName}
          recipients={[reminding.recipient]}
          open={reminding.open}
          onOpenChange={(next) =>
            setReminding((was) => was && { ...was, open: next })
          }
        />
      )}

      <Sheet
        open={confirming !== null}
        onOpenChange={(next) => {
          if (!next) setConfirmId(null);
        }}
      >
        <SheetContent
          side="bottom"
          showCloseButton={false}
          // Asks one question and offers two answers: a confirmation.
          desk="sm"
          className="gap-3.5"
          finalFocus={() => {
            /*
             * Back to the menu the removal was asked from. On a phone the open
             * row is still under the sheet and focus returns into it on its
             * own; at the desk the menu closed for the sheet, so its button is
             * where the reader was. Kept, the button is still there; removed,
             * there is no row to go back to and the default stands.
             */
            const id = askedFrom.current;
            askedFrom.current = null;
            if (id === null) return true;
            return (
              document.querySelector<HTMLElement>(
                `[data-person-menu="${id}"]`,
              ) ?? true
            );
          }}
        >
          <SheetHeader className="gap-1.5 pb-0">
            <SheetTitle className="text-base font-semibold tracking-[-0.015em]">
              {t("removeTitle", { name: confirming?.name ?? "" })}
            </SheetTitle>
            <SheetDescription className="text-pretty">
              {t("removeBody")}
              {confirming?.savedPayouts && ` ${t("removeBodyPayouts")}`}
              {confirming?.recurring?.length
                ? ` ${t("seriesStop", {
                    series: format.list([...confirming.recurring]),
                    count: confirming.recurring.length,
                  })}`
                : null}
            </SheetDescription>
          </SheetHeader>
          <SheetFooter className="flex-row justify-end pt-0">
            <Button
              variant="outline"
              className="h-[42px] px-3.5"
              onClick={() => setConfirmId(null)}
              disabled={pending}
            >
              {t("keepThem")}
            </Button>
            <Button
              variant="destructive"
              className="h-[42px] px-3.5 font-semibold"
              onClick={() => confirming && void onRemove(confirming)}
              disabled={pending}
            >
              {t("remove")}
            </Button>
          </SheetFooter>
        </SheetContent>
      </Sheet>
    </>
  );
}
