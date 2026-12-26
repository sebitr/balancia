/**
 * What a comment can be reacted to with, in the order they are offered.
 *
 * One taken off this list stays in the table and is no longer shown. Adding
 * one needs no migration.
 */
export const REACTIONS = [
  "👍",
  "❤️",
  "😂",
  "🎉",
  "😮",
  "😢",
  "👀",
  "✅",
  "🙏",
  "🔥",
  "👏",
  "🤔",
] as const;

export type Reaction = (typeof REACTIONS)[number];
