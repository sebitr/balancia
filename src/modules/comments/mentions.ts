import type { Person } from "./types";

/**
 * Mentions, between how a comment is kept (`<@participant-id>`) and how a
 * person writes one in a plain text field (`@Ada Lovelace`).
 *
 * The id is what is kept, so a comment names whoever it named after they
 * change their name, and two people called Sam are never confused.
 */
const MENTION =
  /<@([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})>/g;

/** A name can have spaces, so the search goes on past them while it finds someone. */
const TYPED = /(?:^|[\s([{"'«“-])@([^@\n]{0,60})$/u;

/** Every place a kept text names, once each. */
export function mentionedIn(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((match) => match[1]!))];
}

export type BodyPart<P extends Person = Person> =
  | { readonly text: string }
  | { readonly mention: string; readonly person: P | undefined };

/** The kept text in pieces, for showing. */
export function splitMentions<P extends Person>(
  body: string,
  people: readonly P[],
): BodyPart<P>[] {
  const parts: BodyPart<P>[] = [];
  let end = 0;
  for (const match of body.matchAll(MENTION)) {
    if (match.index > end) parts.push({ text: body.slice(end, match.index) });
    const id = match[1]!;
    parts.push({ mention: id, person: people.find((one) => one.id === id) });
    end = match.index + match[0].length;
  }
  if (end < body.length) parts.push({ text: body.slice(end) });
  return parts;
}

/** The kept text on one line, for repeating it in short. */
export function plainText(
  body: string,
  people: readonly Person[],
  someone: string,
): string {
  return splitMentions(body, people)
    .map((part) =>
      "text" in part ? part.text : `@${part.person?.name ?? someone}`,
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A text while it is written: what the field shows, and which stretches of it
 * are people. Kept beside the text because the text alone does not say:
 * "@Ada Lovelace" can be Ada Lovelace, or Ada followed by a word.
 */
export interface MentionDraft {
  readonly text: string;
  readonly mentions: readonly {
    readonly start: number;
    readonly end: number;
    readonly id: string;
  }[];
}

export const EMPTY_DRAFT: MentionDraft = { text: "", mentions: [] };

/** The kept text, ready to be edited. */
export function toDraft(body: string, people: readonly Person[]): MentionDraft {
  let text = "";
  const mentions: { start: number; end: number; id: string }[] = [];
  for (const part of splitMentions(body, people)) {
    if ("text" in part) {
      text += part.text;
      continue;
    }
    const start = text.length;
    text += part.person ? `@${part.person.name}` : `<@${part.mention}>`;
    if (part.person) {
      mentions.push({ start, end: text.length, id: part.mention });
    }
  }
  return { text, mentions };
}

/**
 * The draft after its field changed to `text`, with the caret where the edit
 * ended. Mentions move with the text around them; one that was itself changed
 * is ordinary text from then on.
 */
export function editDraft(
  draft: MentionDraft,
  text: string,
  caret: number,
): MentionDraft {
  const before = draft.text;
  const shorter = Math.min(before.length, text.length);
  let tail = text.length - caret;
  if (
    tail > shorter ||
    before.slice(before.length - tail) !== text.slice(caret)
  ) {
    // Not an edit at the caret (an undo, for one): take what both ends share.
    tail = 0;
    while (tail < shorter && before.at(-1 - tail) === text.at(-1 - tail)) {
      tail += 1;
    }
  }
  let head = 0;
  while (head < shorter - tail && before[head] === text[head]) head += 1;

  const moved = text.length - before.length;
  return {
    text,
    mentions: draft.mentions
      .flatMap((mention) => {
        if (mention.end <= head) return [mention];
        if (mention.start < before.length - tail) return [];
        return [
          {
            ...mention,
            start: mention.start + moved,
            end: mention.end + moved,
          },
        ];
      })
      // "@Ada" with an "m" typed onto it is not Ada any more.
      .filter(({ end }) => !/[\p{L}\p{N}]/u.test(text[end] ?? "")),
  };
}

/** Puts a person where the mention being typed is, and says where the caret goes. */
export function insertMention(
  draft: MentionDraft,
  { start, caret }: { start: number; caret: number },
  person: Person,
): { draft: MentionDraft; caret: number } {
  const after = draft.text.slice(caret);
  const space = /^\s/.test(after) ? "" : " ";
  const text = `${draft.text.slice(0, start)}@${person.name}${space}${after}`;
  const end = start + 1 + person.name.length;
  const next = editDraft(draft, text, text.length - after.length);
  return {
    draft: {
      text,
      mentions: [
        ...next.mentions.filter(
          (mention) => mention.end <= start || mention.start >= end,
        ),
        { start, end, id: person.id },
      ].sort((a, b) => a.start - b.start),
    },
    // Past the space, whether it was there or not, but not on to the next line.
    caret: text[end] === "\n" ? end : end + 1,
  };
}

/** The draft as it is kept. A whole name typed by hand counts as a mention too. */
export function toBody(draft: MentionDraft, people: readonly Person[]): string {
  let body = "";
  let end = 0;
  for (const mention of draft.mentions) {
    body += withTypedNames(draft.text.slice(end, mention.start), people);
    body += `<@${mention.id}>`;
    end = mention.end;
  }
  return (body + withTypedNames(draft.text.slice(end), people)).trim();
}

/** For comparing names: without case or accents. The length is kept. */
function fold(value: string): string {
  return [...value.normalize("NFC")]
    .map((letter) =>
      letter.length > 1 ? letter : letter.normalize("NFD")[0]!.toLowerCase()[0],
    )
    .join("");
}

/**
 * Names as a person types them, in any case, with or without the accents. Only
 * a name one person has: which Sam was meant is for the list to settle.
 */
function withTypedNames(typed: string, people: readonly Person[]): string {
  const text = typed.normalize("NFC");
  const names = people
    .map(({ id, name }) => ({ id, name: fold(name) }))
    .filter(
      (one, _, all) => all.filter(({ name }) => name === one.name).length === 1,
    )
    // The longest first, or "@Ada Lovelace" would become a mention of "Ada".
    .sort((a, b) => b.name.length - a.name.length);
  let result = "";
  let index = 0;
  while (index < text.length) {
    const starts =
      text[index] === "@" && !/[\p{L}\p{N}]/u.test(text[index - 1] ?? "");
    const found = starts
      ? names.find(({ name }) => {
          const end = index + 1 + name.length;
          return (
            fold(text.slice(index + 1, end)) === name &&
            // "@Jean-Pierre" is not Jean, and "@ada@example.com" is an address.
            !/^(?:[\p{L}\p{N}]|[-@]\p{L})/u.test(text.slice(end))
          );
        })
      : undefined;
    result += found ? `<@${found.id}>` : text[index];
    index += found ? 1 + found.name.length : 1;
  }
  return result;
}

/**
 * The mention being typed right before the caret: where its `@` is, and what
 * follows. Not one that is a person already.
 */
export function findTypedMention(
  { text, mentions }: MentionDraft,
  caret: number,
): { start: number; query: string } | null {
  const query = TYPED.exec(text.slice(0, caret))?.[1];
  if (query === undefined) return null;
  const start = caret - query.length - 1;
  return mentions.some((mention) => mention.start === start)
    ? null
    : { start, query };
}

/** Who that could be: any word of the name begins with it. */
export function matchPeople<P extends Person>(
  people: readonly P[],
  query: string,
): P[] {
  // "Ada " with its space is a name that is finished.
  if (/^\s|\s$/.test(query)) return [];
  const wanted = fold(query);
  return people.filter(({ name }) => ` ${fold(name)}`.includes(` ${wanted}`));
}
