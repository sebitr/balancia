"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import { Ellipsis, Pencil, Reply, Trash2 } from "lucide-react";
import { PersonAvatar } from "@/components/entries/detail-blocks";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { plainText, splitMentions } from "@/modules/comments/mentions";
import { REACTIONS, type Reaction } from "@/modules/comments/reactions";
import type { CommentView } from "@/modules/comments/types";
import { cn } from "@/lib/utils";

/** The element a quote leads to. */
const idOf = (commentId: string) => `comment-${commentId}`;

/** One comment: others on the left with their face, the reader's on the right. */
export function CommentBubble({
  comment,
  name,
  time,
  quoted,
  writable,
  onReply,
  onEdit,
  onDelete,
  onReact,
}: {
  comment: CommentView;
  /** "You" for the reader's own. */
  name: string;
  time: string;
  /** What this answers, while it is there to be read. */
  quoted: { comment: CommentView; name: string } | undefined;
  writable: boolean;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onReact: (emoji: Reaction, on: boolean) => void;
}) {
  const t = useTranslations("transactionDetail.comments");
  const { mine } = comment;
  const someone = t("someone");

  return (
    <li
      id={idOf(comment.id)}
      tabIndex={-1}
      className={cn(
        "flex scroll-mt-24 gap-2 rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring",
        mine && "flex-row-reverse",
      )}
    >
      {!mine && (
        <span aria-hidden="true">
          <PersonAvatar name={name} />
        </span>
      )}
      <div
        className={cn(
          "flex max-w-[82%] min-w-0 flex-col",
          mine ? "items-end" : "items-start",
        )}
      >
        <div
          className={cn(
            "flex max-w-full min-w-0 items-center gap-1.5 px-0.5 pb-1 text-xs text-muted-foreground",
            mine && "flex-row-reverse",
          )}
        >
          <p className="flex min-w-0 items-baseline gap-1.5">
            <span className="truncate text-sm font-semibold text-foreground">
              {name}
            </span>{" "}
            <time dateTime={comment.createdAt} className="shrink-0">
              {time}
            </time>{" "}
            {comment.edited && <span className="shrink-0">{t("edited")}</span>}
          </p>
          {writable && (
            <Menu
              comment={comment}
              label={mine ? t("optionsOwn") : t("options", { name })}
              onReply={onReply}
              onEdit={onEdit}
              onDelete={onDelete}
              onReact={onReact}
            />
          )}
        </div>
        <div
          className={cn(
            "max-w-full rounded-[14px] px-3 py-2 text-sm",
            mine
              ? "rounded-tr-[4px] bg-[color-mix(in_oklab,var(--primary)_12%,var(--card))]"
              : "rounded-tl-[4px] bg-muted",
          )}
        >
          {comment.replyTo &&
            (quoted ? (
              <button
                type="button"
                aria-label={t("showQuoted", { name: quoted.name })}
                onClick={() => {
                  const target = document.getElementById(
                    idOf(quoted.comment.id),
                  );
                  target?.scrollIntoView({ block: "nearest" });
                  target?.focus({ preventScroll: true });
                }}
                className="mb-1.5 flex w-full min-w-0 gap-2 rounded-sm text-left text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="w-[3px] shrink-0 rounded-full bg-primary" />
                <span className="min-w-0">
                  <span className="block truncate font-semibold">
                    {quoted.name}
                  </span>
                  <span className="line-clamp-2 wrap-anywhere text-muted-foreground">
                    {plainText(
                      quoted.comment.body,
                      quoted.comment.mentions,
                      someone,
                    )}
                  </span>
                </span>
              </button>
            ) : (
              <p className="mb-1.5 flex gap-2 text-xs text-muted-foreground">
                <span className="w-[3px] shrink-0 rounded-full bg-border" />
                {t("quoteGone")}
              </p>
            ))}
          <p className="wrap-anywhere whitespace-pre-wrap">
            {splitMentions(comment.body, comment.mentions).map((part, index) =>
              "text" in part ? (
                part.text
              ) : (
                <span
                  key={index}
                  className={cn(
                    "font-semibold",
                    part.person?.me && "rounded-sm bg-primary/20 px-0.5",
                  )}
                >
                  @{part.person?.name ?? someone}
                </span>
              ),
            )}
          </p>
        </div>
        {comment.reactions.length > 0 && (
          <div
            className={cn("mt-1.5 flex flex-wrap gap-1", mine && "justify-end")}
          >
            {comment.reactions.map(({ emoji, mine: own, names }) => {
              const who = `${emoji} ${names.join(", ")}`;
              const look = cn(
                "inline-flex h-7 items-center gap-1 rounded-full border px-2 text-xs tabular-nums",
                own && "border-primary bg-primary/10",
              );
              const inside = (
                <>
                  <span aria-hidden="true">{emoji}</span>
                  <span aria-hidden="true">{names.length}</span>
                </>
              );
              return writable ? (
                <button
                  key={emoji}
                  type="button"
                  aria-pressed={own}
                  aria-label={who}
                  title={names.join(", ")}
                  onClick={() => onReact(emoji, !own)}
                  className={cn(
                    look,
                    "tap-target outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  )}
                >
                  {inside}
                </button>
              ) : (
                <span key={emoji} title={names.join(", ")} className={look}>
                  <span className="sr-only">{who}</span>
                  {inside}
                </span>
              );
            })}
          </div>
        )}
      </div>
    </li>
  );
}

/** Reactions first, being what is wanted most, then what can be done. */
function Menu({
  comment,
  label,
  onReply,
  onEdit,
  onDelete,
  onReact,
}: {
  comment: CommentView;
  label: string;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onReact: (emoji: Reaction, on: boolean) => void;
}) {
  const t = useTranslations("transactionDetail.comments");
  /** Run once the menu is gone and has let go of the focus. */
  const next = useRef<(() => void) | null>(null);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          className="text-muted-foreground"
        >
          <Ellipsis aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align={comment.mine ? "end" : "start"}
        collisionPadding={12}
        className="w-max"
        onCloseAutoFocus={(event) => {
          if (!next.current) return;
          event.preventDefault();
          next.current();
          next.current = null;
        }}
      >
        <div className="grid grid-cols-6">
          {REACTIONS.map((emoji) => {
            const own = comment.reactions.some(
              (one) => one.emoji === emoji && one.mine,
            );
            return (
              <DropdownMenuCheckboxItem
                key={emoji}
                checked={own}
                aria-label={t("react", { emoji })}
                onCheckedChange={(on) => onReact(emoji, on)}
                className="size-11 justify-center p-0 text-lg data-[state=checked]:bg-primary/15 md:size-9 [&>[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden"
              >
                {emoji}
              </DropdownMenuCheckboxItem>
            );
          })}
        </div>
        {comment.reactions.length > 0 && (
          // Who it was, where there is no pointer to rest on a chip.
          <ul className="max-w-66 px-1.5 pt-1 pb-1.5 text-xs text-muted-foreground md:max-w-54">
            {comment.reactions.map(({ emoji, names }) => (
              <li key={emoji}>
                {emoji} {names.join(", ")}
              </li>
            ))}
          </ul>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          className={ITEM}
          onSelect={() => (next.current = onReply)}
        >
          <Reply aria-hidden="true" />
          {t("reply")}
        </DropdownMenuItem>
        {comment.mine && (
          <DropdownMenuItem
            className={ITEM}
            onSelect={() => (next.current = onEdit)}
          >
            <Pencil aria-hidden="true" />
            {t("edit")}
          </DropdownMenuItem>
        )}
        {comment.canDelete && (
          <DropdownMenuItem
            variant="destructive"
            className={ITEM}
            onSelect={onDelete}
          >
            <Trash2 aria-hidden="true" />
            {t("delete")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const ITEM = "min-h-11 md:min-h-7";
