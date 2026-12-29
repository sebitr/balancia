import { useFormatter, useTranslations } from "next-intl";

/** More than this many and the line would be a paragraph under a name. */
const NAMED = 3;

/**
 * Group names as one phrase: "Flat, Ski trip and Lisbon trip", or "Flat and 5
 * other groups" once there are too many to read.
 */
export function useGroupNames(): (names: readonly string[]) => string {
  const t = useTranslations("people.list");
  const format = useFormatter();
  return (names) =>
    names.length > NAMED
      ? t("andOthers", { group: names[0]!, count: names.length - 1 })
      : format.list([...names], { type: "conjunction" });
}
