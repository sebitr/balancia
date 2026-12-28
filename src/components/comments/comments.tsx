"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { useDateFormatter } from "@/i18n/format-context";
import type { ActionResult } from "@/lib/actions";
import {
  addCommentAction,
  deleteCommentAction,
  editCommentAction,
  markCommentsSeenAction,
  reactAction,
  restoreCommentAction,
} from "@/modules/comments/actions";
import type { Reaction } from "@/modules/comments/reactions";
import type { CommentView, Person } from "@/modules/comments/types";
import { toastUndoable } from "@/components/ui/sonner";
import { CommentBubble } from "./comment-bubble";
import { EditComment, NewComment } from "./comment-forms";

/** How often a page being looked at asks whether somebody wrote something. */
const EVERY_MS = 20_000;

/**
 * What people wrote to each other about one entry.
 *
 * Every change answers with the comments as the server has them, and what
 * others write is asked for every so often while the page is looked at. An
 * answer to that question that was on its way while the reader changed
 * something is thrown away: it would undo on screen what they just did.
 */
export function Comments({
  groupId,
  expenseId,
  timeZone,
  now: servedAt,
  initial,
  people,
  writable,
}: {
  groupId: string;
  expenseId: string;
  /** The group's, so that everybody reads one time under one day. */
  timeZone: string;
  /** When the server drew this, for "Today". */
  now: string;
  initial: readonly CommentView[];
  /** Who can be mentioned. */
  people: readonly Person[];
  /** Not in an archived group, nor for somebody without a place in it. */
  writable: boolean;
}) {
  const t = useTranslations("transactionDetail.comments");
  const tCommon = useTranslations("common");
  const dates = useDateFormatter();
  const [{ comments, now }, setShown] = useState({
    comments: initial,
    now: Date.parse(servedAt),
  });
  const [replyingTo, setReplyingTo] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  /** Counts the reader's own changes, at their start and at their end. */
  const changes = useRef(0);
  const at = { groupId, expenseId };

  const show = useCallback(
    (next: readonly CommentView[]) =>
      setShown({ comments: next, now: Date.now() }),
    [],
  );

  useEffect(() => {
    const ask = async () => {
      if (document.visibilityState !== "visible" || !navigator.onLine) return;
      const before = changes.current;
      try {
        const response = await fetch(
          `/api/groups/${groupId}/expenses/${expenseId}/comments`,
          { cache: "no-store" },
        );
        if (!response.ok) return;
        const answer = (await response.json()) as { comments: CommentView[] };
        if (changes.current === before) show(answer.comments);
      } catch {
        // Asked again in a moment, and nobody is waiting for it.
      }
    };
    const again = () => void ask();
    const timer = window.setInterval(again, EVERY_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [groupId, expenseId, show]);

  // Read here, so neither the bell nor an email has to say it any more.
  const latest = comments.findLast((comment) => !comment.mine)?.id;
  useEffect(() => {
    if (!latest) return;
    markCommentsSeenAction({ groupId, expenseId }).catch(() => undefined);
  }, [groupId, expenseId, latest]);

  /** Makes a change and shows what came of it. A refusal is said. */
  const change = async (
    action: () => Promise<ActionResult<CommentView[]>>,
  ): Promise<boolean> => {
    changes.current += 1;
    try {
      const result = await action();
      if (!result.ok) {
        toast.error(result.error);
        return false;
      }
      if (result.data) show(result.data);
      return true;
    } catch {
      toast.error(t("failed"));
      return false;
    } finally {
      changes.current += 1;
    }
  };

  const remove = async (comment: CommentView) => {
    const one = { ...at, commentId: comment.id };
    if (!(await change(() => deleteCommentAction(one)))) return;
    if (replyingTo === comment.id) setReplyingTo(null);
    // The menu this was chosen from is gone with the comment.
    list.current?.focus();
    toastUndoable(t("deleted"), {
      label: tCommon("undo"),
      onUndo: () => change(() => restoreCommentAction(one)),
    });
  };

  const react = (comment: CommentView, emoji: Reaction, on: boolean) =>
    change(() => reactAction({ ...at, commentId: comment.id, emoji, on }));

  const nameOf = (comment: CommentView) =>
    comment.mine ? t("you") : (comment.author?.name ?? t("someone"));

  /** The day an instant falls on, which is also what tells two days apart. */
  const dayOf = (instant: string | number) => {
    const day = dates.at(instant, { timeZone });
    if (day === dates.at(now, { timeZone })) return t("today");
    return day === dates.at(now - 24 * 60 * 60 * 1000, { timeZone })
      ? t("yesterday")
      : day;
  };

  const answered = comments.find((comment) => comment.id === replyingTo);

  return (
    <div className="rounded-xl bg-card shadow-[0_0_0_1px_var(--border)]">
      {comments.length === 0 && writable && (
        <p className="px-3.5 pt-3.5 pb-3 text-xs text-muted-foreground lg:px-4">
          {t("empty")}
        </p>
      )}
      <ol
        ref={list}
        tabIndex={-1}
        aria-label={t("title")}
        aria-live="polite"
        aria-relevant="additions"
        className="flex flex-col gap-3.5 p-3.5 outline-none empty:hidden lg:px-4"
      >
        {comments.flatMap((comment, index) => {
          const day = dayOf(comment.createdAt);
          const before = comments[index - 1];
          const quoted = comments.find(
            (other) => other.id === comment.replyTo?.id,
          );
          return [
            ...(!before || dayOf(before.createdAt) !== day
              ? [
                  <li
                    key={`day-${comment.id}`}
                    className="text-center text-xs text-muted-foreground"
                  >
                    {day}
                  </li>,
                ]
              : []),
            editing === comment.id ? (
              <li key={comment.id}>
                <EditComment
                  comment={comment}
                  people={people}
                  onCancel={() => setEditing(null)}
                  onSave={(body) =>
                    change(() =>
                      editCommentAction({
                        ...at,
                        commentId: comment.id,
                        body,
                      }),
                    )
                  }
                />
              </li>
            ) : (
              <CommentBubble
                key={comment.id}
                comment={comment}
                name={nameOf(comment)}
                time={dates.clock(comment.createdAt, timeZone)}
                quoted={quoted && { comment: quoted, name: nameOf(quoted) }}
                writable={writable}
                onReply={() => {
                  setReplyingTo(comment.id);
                  field.current?.focus();
                }}
                onEdit={() => setEditing(comment.id)}
                onDelete={() => void remove(comment)}
                onReact={(emoji, on) => void react(comment, emoji, on)}
              />
            ),
          ];
        })}
      </ol>
      {writable ? (
        <NewComment
          key={expenseId}
          expenseId={expenseId}
          fieldRef={field}
          people={people}
          divided={comments.length > 0}
          answered={
            answered && {
              comment: answered,
              title: answered.mine
                ? t("replyingToSelf")
                : t("replyingTo", { name: nameOf(answered) }),
            }
          }
          onCancelReply={() => setReplyingTo(null)}
          onSend={async (id, body) => {
            const sent = await change(() =>
              addCommentAction({ ...at, id, body, replyToId: answered?.id }),
            );
            if (sent) setReplyingTo(null);
            return sent;
          }}
        />
      ) : (
        <p className="border-t px-3.5 py-3 text-xs text-muted-foreground first:border-t-0 lg:px-4">
          {t("archived")}
        </p>
      )}
    </div>
  );
}
