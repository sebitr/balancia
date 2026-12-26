import type { Reaction } from "./reactions";

/** A comment as one reader sees it. */
export interface CommentView {
  readonly id: string;
  /** Plain text, each mention still `<@id>`: see `mentions.ts`. */
  readonly body: string;
  /** Null once the place it was written from is gone altogether. */
  readonly author: Person | null;
  readonly mine: boolean;
  /** The author's own, or anybody's for the group's owner. */
  readonly canDelete: boolean;
  /** ISO instant. */
  readonly createdAt: string;
  readonly edited: boolean;
  /** What it answers. A null id is a comment that has been deleted since. */
  readonly replyTo: { readonly id: string | null } | null;
  /** Everybody `body` names, by the name they have now. */
  readonly mentions: readonly (Person & { readonly me: boolean })[];
  readonly reactions: readonly ReactionView[];
}

export interface ReactionView {
  readonly emoji: Reaction;
  readonly mine: boolean;
  /** Who, in the order they reacted. */
  readonly names: readonly string[];
}

export interface Person {
  /** The place in the group. */
  readonly id: string;
  readonly name: string;
}

/** Long enough for a paragraph, and no longer than a screen. */
export const COMMENT_LENGTH = 2000;

/** The same text as it is kept, where a short name is a long id. */
export const KEPT_LENGTH = 6000;
