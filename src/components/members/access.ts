import type { PersonView } from "./people-card";

/**
 * How far somebody has got with getting into the group.
 *
 * - `account`: signs in.
 * - `joined`: no account, and has opened a link and picked their name.
 * - `asked`: an account was asked to take this place and has not answered.
 * - `unopened`: holds a personal link nobody has opened yet.
 * - `lapsed`: the same, and the link ran out first.
 * - `none`: a name in the expenses, with no way in.
 */
export type AccessState =
  "account" | "joined" | "asked" | "unopened" | "lapsed" | "none";

export function accessStateOf(person: PersonView): AccessState {
  if (person.access === "account") return "account";
  if (person.awaitingAnswer) return "asked";
  if (person.access !== "link" || !person.link) return "none";
  if (person.link.lastUsedAt) return "joined";
  return person.link.expired ? "lapsed" : "unopened";
}

/**
 * Whether this person can see the group today, which is what the People screen
 * is split on. Asked of the link rather than of the state above: a guest whose
 * place an account has been asked to take is still in on their own link until
 * that account accepts.
 */
export function hasJoined(person: PersonView): boolean {
  return (
    person.access === "account" ||
    (person.access === "link" && Boolean(person.link?.lastUsedAt))
  );
}
