"use client";

import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import { useTranslations } from "next-intl";
import { PersonAvatar } from "@/components/entries/detail-blocks";
import { Textarea } from "@/components/ui/textarea";
import {
  editDraft,
  findTypedMention,
  insertMention,
  matchPeople,
  type MentionDraft,
} from "@/modules/comments/mentions";
import { COMMENT_LENGTH, type Person } from "@/modules/comments/types";

const MAX_SHOWN = 6;

/**
 * A text field that offers people while an `@` name is typed in it, and says
 * so when nobody has that name: without a word, "@seb" looks like a mention
 * and reaches nobody.
 *
 * Enter makes a new line, as in every other field of this size; Ctrl or ⌘
 * with it sends.
 */
export function MentionField({
  ref,
  value,
  onChange,
  people,
  onSubmit,
  onEscape,
  label,
  placeholder,
  readOnly,
}: {
  ref: RefObject<HTMLTextAreaElement | null>;
  value: MentionDraft;
  onChange: (value: MentionDraft) => void;
  people: readonly Person[];
  onSubmit: () => void;
  onEscape?: () => void;
  label: string;
  placeholder?: string;
  readOnly: boolean;
}) {
  const t = useTranslations("transactionDetail.comments");
  const listId = useId();
  const caretAfterPick = useRef<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [chosen, setChosen] = useState(0);
  const [focused, setFocused] = useState(false);
  /** Where the `@` is whose list was closed with Escape. */
  const [dismissed, setDismissed] = useState<number | null>(null);

  const found = focused ? findTypedMention(value, caret) : null;
  const typed = found?.start === dismissed ? null : found;
  const matches = typed
    ? matchPeople(people, typed.query).slice(0, MAX_SHOWN)
    : [];
  const open = matches.length > 0;
  const active = Math.min(chosen, matches.length - 1);
  const optionId = (index: number) => `${listId}-${index}`;
  // Past a space it is more likely an ordinary "@".
  const nobody =
    typed && !open && typed.query !== "" && !/\s/.test(typed.query)
      ? t("nobody", { query: typed.query })
      : null;

  useLayoutEffect(() => {
    if (caretAfterPick.current === null) return;
    ref.current?.setSelectionRange(
      caretAfterPick.current,
      caretAfterPick.current,
    );
    caretAfterPick.current = null;
  }, [ref, value]);

  const pick = (person: Person) => {
    if (!typed) return;
    const next = insertMention(value, { start: typed.start, caret }, person);
    caretAfterPick.current = next.caret;
    setCaret(next.caret);
    setChosen(0);
    onChange(next.draft);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter and the arrows belong to an input method while it composes.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      onSubmit();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) {
      return;
    }
    if (event.key === "Escape") {
      if (open || nobody) setDismissed(typed?.start ?? null);
      else if (onEscape) onEscape();
      else return;
    } else if (!open) {
      return;
    } else if (event.key === "ArrowDown") {
      setChosen((active + 1) % matches.length);
    } else if (event.key === "ArrowUp") {
      setChosen((active - 1 + matches.length) % matches.length);
    } else if (event.key === "Enter" || event.key === "Tab") {
      pick(matches[active]!);
    } else {
      return;
    }
    event.preventDefault();
  };

  return (
    <div className="relative min-w-0 flex-1">
      <Textarea
        ref={ref}
        rows={1}
        value={value.text}
        aria-label={label}
        placeholder={placeholder}
        readOnly={readOnly}
        maxLength={COMMENT_LENGTH}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? optionId(active) : undefined}
        // The margin keeps a phone's docked bars off it when it is scrolled to.
        className="max-h-60 min-h-11 resize-none scroll-mb-40 rounded-xl px-3 py-2 md:min-h-9.5"
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSelect={(event) => {
          const { selectionEnd } = event.currentTarget;
          if (selectionEnd === caret) return;
          setCaret(selectionEnd);
          if (findTypedMention(value, selectionEnd)?.start !== found?.start) {
            setChosen(0);
          }
        }}
        onChange={(event) => {
          const { selectionEnd } = event.target;
          const next = editDraft(value, event.target.value, selectionEnd);
          setCaret(selectionEnd);
          setChosen(0);
          // A new `@` in the same place is a new question.
          if (!findTypedMention(next, selectionEnd)) setDismissed(null);
          onChange(next);
        }}
        onKeyDown={onKeyDown}
      />
      {open && (
        // Above the field, where neither a phone's keyboard nor the end of the
        // page hides it.
        <div
          id={listId}
          role="listbox"
          aria-label={t("people")}
          className="absolute bottom-full left-0 z-30 mb-1.5 max-h-72 w-64 max-w-full overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10"
        >
          {matches.map((person, index) => (
            <div
              key={person.id}
              id={optionId(index)}
              role="option"
              aria-selected={index === active}
              data-active={index === active || undefined}
              // The field keeps the focus, and with it a phone's keyboard.
              onMouseDown={(event) => event.preventDefault()}
              onPointerMove={() => setChosen(index)}
              onClick={() => pick(person)}
              className="flex min-h-11 cursor-default items-center gap-2 rounded-md px-2 text-sm md:min-h-9 data-active:bg-accent data-active:text-accent-foreground"
            >
              <span aria-hidden="true">
                <PersonAvatar name={person.name} small />
              </span>
              <span className="truncate">{person.name}</span>
            </div>
          ))}
        </div>
      )}
      <div aria-live="polite">
        {nobody ? (
          <p className="absolute bottom-full left-0 z-30 mb-1.5 max-w-full rounded-lg bg-popover px-3 py-2 text-xs wrap-anywhere text-muted-foreground shadow-md ring-1 ring-foreground/10">
            {nobody}
          </p>
        ) : open ? (
          <span className="sr-only">
            {t("found", { count: matches.length })}
          </span>
        ) : null}
      </div>
    </div>
  );
}
