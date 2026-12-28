"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { useTranslations } from "next-intl";
import { ArrowUp, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useDeviceActor } from "@/components/offline/device-actor";
import { randomKey } from "@/lib/offline/idb";
import {
  EMPTY_DRAFT,
  plainText,
  toBody,
  toDraft,
  type MentionDraft,
} from "@/modules/comments/mentions";
import type { CommentView, Person } from "@/modules/comments/types";
import { cn } from "@/lib/utils";
import { MentionField } from "./mention-field";

/**
 * What has been typed and not sent, by entry, for as long as the app is open.
 * Leaving the page takes one tap and must not cost anybody their text.
 *
 * And by who typed it, since signing out and in again reloads nothing: the
 * next person to open the entry in this tab would find the words in the field,
 * and send them as their own.
 */
const unsent = new Map<string, MentionDraft>();

/** Writes a new comment, or an answer to one. */
export function NewComment({
  expenseId,
  fieldRef,
  people,
  divided,
  answered,
  onCancelReply,
  onSend,
}: {
  expenseId: string;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  people: readonly Person[];
  /** Whether there is anything above it to be set apart from. */
  divided: boolean;
  answered: { comment: CommentView; title: string } | undefined;
  onCancelReply: () => void;
  /** Whether it was kept. The text stays in the field until it is. */
  onSend: (id: string, body: string) => Promise<boolean>;
}) {
  const t = useTranslations("transactionDetail.comments");
  const actor = useDeviceActor();
  const draftKey = `${expenseId} ${actor?.participantId ?? actor?.userId ?? ""}`;
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const [sending, setSending] = useState(false);
  /** The same send tried again keeps its id, so it cannot arrive twice. */
  const attempt = useRef({ id: "", what: "" });
  const body = toBody(draft, people);

  // Not the first render, which has to match the server's.
  useEffect(() => {
    const kept = unsent.get(draftKey);
    // eslint-disable-next-line react-hooks/set-state-in-effect -- see above
    if (kept) setDraft(kept);
  }, [draftKey]);

  const change = (next: MentionDraft) => {
    unsent.set(draftKey, next);
    setDraft(next);
  };

  const send = async () => {
    if (!body || sending) return;
    const what = `${answered?.comment.id ?? ""} ${body}`;
    if (attempt.current.what !== what) {
      attempt.current = { id: randomKey(), what };
    }
    setSending(true);
    const sent = await onSend(attempt.current.id, body);
    setSending(false);
    if (!sent) return;
    attempt.current = { id: "", what: "" };
    unsent.delete(draftKey);
    setDraft(EMPTY_DRAFT);
    fieldRef.current?.focus();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
      className={cn("px-3 py-2.5 lg:px-4", divided && "border-t")}
    >
      {answered && (
        <div className="mb-2 flex items-center gap-2 text-xs">
          <span className="w-[3px] shrink-0 self-stretch rounded-full bg-primary" />
          <div role="status" className="min-w-0 flex-1">
            <p className="truncate font-semibold">{answered.title}</p>
            <p className="truncate text-muted-foreground">
              {plainText(
                answered.comment.body,
                answered.comment.mentions,
                t("someone"),
              )}
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={t("cancelReply")}
            onClick={onCancelReply}
          >
            <X aria-hidden="true" />
          </Button>
        </div>
      )}
      <div className="flex items-end gap-2">
        <MentionField
          ref={fieldRef}
          value={draft}
          onChange={change}
          people={people}
          onSubmit={() => void send()}
          onEscape={answered && onCancelReply}
          label={t("write")}
          placeholder={t("write")}
          readOnly={sending}
        />
        <Button
          type="submit"
          size="icon"
          aria-label={t("send")}
          disabled={!body || sending}
          className="size-11 rounded-xl md:size-9.5"
        >
          <ArrowUp aria-hidden="true" />
        </Button>
      </div>
    </form>
  );
}

/** Changes a comment, where its bubble was. */
export function EditComment({
  comment,
  people,
  onCancel,
  onSave,
}: {
  comment: CommentView;
  people: readonly Person[];
  onCancel: () => void;
  onSave: (body: string) => Promise<boolean>;
}) {
  const t = useTranslations("transactionDetail.comments");
  // Somebody named before may have left since, and is still named here.
  const known = [
    ...people,
    ...comment.mentions.filter(
      (one) => !people.some((person) => person.id === one.id),
    ),
  ];
  const [draft, setDraft] = useState(() => toDraft(comment.body, known));
  const [saving, setSaving] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const body = toBody(draft, known);

  // The menu this was opened from is gone, so the focus goes on in here.
  useEffect(() => {
    const element = field.current;
    element?.focus();
    element?.setSelectionRange(element.value.length, element.value.length);
  }, []);

  const save = async () => {
    if (!body || saving) return;
    setSaving(true);
    const saved = body === comment.body || (await onSave(body));
    setSaving(false);
    if (saved) onCancel();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
      className="flex flex-col gap-2"
    >
      <MentionField
        ref={field}
        value={draft}
        onChange={setDraft}
        people={people}
        onSubmit={() => void save()}
        onEscape={onCancel}
        label={t("editLabel")}
        readOnly={saving}
      />
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {t("cancel")}
        </Button>
        <Button type="submit" disabled={!body || saving}>
          {t("save")}
        </Button>
      </div>
    </form>
  );
}
