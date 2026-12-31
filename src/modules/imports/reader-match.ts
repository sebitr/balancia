/** A name as words, without case or accents. */
function wordsOf(name: string): string[] {
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[\s.]+/)
    .filter((word) => word !== "");
}

/**
 * The name in a file that is probably the reader, or null.
 *
 * Splitwise writes whole names and a group here mostly holds first names, so
 * the same first name is enough unless the rest contradicts it: "Ada" and
 * "Ada L." are both Ada Lovelace, and "Ada Byron" is not. Two names it could
 * be are no guess at all.
 *
 * It is only ever the starting answer to a question the reader is shown. For
 * the other people in the file nobody is asked, so nothing is guessed.
 */
export function likelyReader(
  names: readonly string[],
  reader: string,
): string | null {
  const own = wordsOf(reader);
  if (own.length === 0) return null;

  const matches = names.filter((name) => {
    const words = wordsOf(name);
    if (words.length === 0 || words[0] !== own[0]) return false;
    const shared = Math.min(words.length, own.length);
    return words
      .slice(1, shared)
      .every(
        (word, index) =>
          word.startsWith(own[index + 1]) || own[index + 1].startsWith(word),
      );
  });
  return matches.length === 1 ? matches[0] : null;
}
