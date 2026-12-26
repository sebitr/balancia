/**
 * Reading PostgreSQL's answer when a write is refused.
 *
 * Lives here rather than beside the first caller that needed it. A unique
 * index is how two of this codebase's guarantees are actually enforced — one
 * account per email address, one entry per client key — and both have to
 * recognise the same refusal. Importing that recognition from the auth service,
 * where it started, would drag password hashing into the expense module's
 * graph to ask a question about a SQLSTATE.
 */

/**
 * Detects PostgreSQL's unique_violation (SQLSTATE 23505).
 */
export function isUniqueViolation(error: unknown): boolean {
  return hasSqlState(error, ["23505"]);
}

/**
 * Detects a refusal of text the database cannot hold, which in practice is a
 * NUL character somebody pasted: valid in JavaScript and in no PostgreSQL
 * string. 22021 is what a text column answers, 22P05 what a jsonb one does.
 *
 * Asked where errors become answers rather than in each schema, so a field
 * added next year is covered without anybody remembering to.
 */
export function isUnsavableText(error: unknown): boolean {
  return hasSqlState(error, ["22021", "22P05"]);
}

/**
 * Drizzle wraps driver errors, so the code lives on `cause` rather than on the
 * error itself; matching on the message text would break the moment the
 * wrapper's wording changes.
 */
function hasSqlState(error: unknown, states: readonly string[]): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current; depth += 1) {
    if (typeof current === "object" && "code" in current) {
      if (states.includes(String(current.code))) return true;
    }
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
