"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { Section } from "@/components/dashboard/group-sections";
import { KnownFace, matchKnownPeople } from "@/components/members/known-people";
import { PUSH } from "@/components/motion/transitions";
import { Input } from "@/components/ui/input";
import { IntentLink } from "@/components/ui/intent-link";
import { Fold } from "./fold";
import { PersonFigures } from "./person-figures";
import { personPath, type PersonRowView } from "./person-view";
import { useGroupNames } from "./use-group-names";

/**
 * Home, by person: the same balances as the list of groups, one row to each
 * person the reader shares an open group with, however many groups that is.
 *
 * The rows are the group rows' anatomy and the sections are in the same order
 * for the same reasons (see `group-sections.tsx`). What differs is the last
 * section's name: a person is never "settled up" here, since the other groups
 * they are in are none of the reader's business and may say otherwise.
 *
 * Under a couple of screens of people there is nothing to search and nothing
 * worth hiding. Past that, a field narrows all three sections at once, and the
 * people with nothing open fold away behind their count.
 */
const MANY = 12;

export function PeopleList({
  needsYou,
  owesYou,
  square,
}: {
  needsYou: readonly PersonRowView[];
  owesYou: readonly PersonRowView[];
  square: readonly PersonRowView[];
}) {
  const t = useTranslations("people.list");
  const tHome = useTranslations("dashboard");
  const [query, setQuery] = useState("");

  const count = needsYou.length + owesYou.length + square.length;
  const many = count >= MANY;
  const searching = query.trim() !== "";
  const found = {
    needsYou: matchKnownPeople(needsYou, query),
    owesYou: matchKnownPeople(owesYou, query),
    square: matchKnownPeople(square, query),
  };
  const nobody =
    found.needsYou.length + found.owesYou.length + found.square.length === 0;
  // With nobody else on the screen there is nothing to fold them out of the
  // way of.
  const folds = many && !searching && count > square.length;

  return (
    <div className="flex flex-col gap-[26px]">
      {many && (
        <div className="relative">
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label={t("searchLabel")}
            placeholder={t("searchPlaceholder", { count })}
            className="h-11 rounded-xl pl-9.5 text-base md:text-sm lg:h-10"
          />
        </div>
      )}

      {found.needsYou.length > 0 && (
        <Section label={tHome("sectionNeedsYou")}>
          <Rows people={found.needsYou} />
        </Section>
      )}
      {found.owesYou.length > 0 && (
        <Section label={tHome("sectionYouAreOwed")}>
          <Rows people={found.owesYou} />
        </Section>
      )}
      {found.square.length > 0 &&
        (folds ? (
          <Fold label={t("squareMany", { count: square.length })}>
            <Rows people={found.square} />
          </Fold>
        ) : (
          <Section label={t("square")}>
            <Rows people={found.square} />
          </Section>
        ))}

      {nobody && (
        <p role="status" className="border-t py-3.5 text-sm">
          {t("noMatch", { query: query.trim() })}
        </p>
      )}
    </div>
  );
}

function Rows({ people }: { people: readonly PersonRowView[] }) {
  const t = useTranslations("people.list");
  const groupNames = useGroupNames();

  return (
    <ul>
      {people.map((person) => (
        <li key={person.handle} className="border-t">
          <IntentLink
            href={personPath(person.handle)}
            transitionTypes={PUSH}
            className="flex items-center gap-3 py-3.5 transition-colors hover:bg-wash-1 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:translate-y-px motion-reduce:transition-none motion-reduce:active:translate-y-0 lg:gap-3.5"
          >
            <KnownFace person={person} className="size-10 lg:size-9" />
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="line-clamp-2 text-base font-medium tracking-[-0.01em] wrap-anywhere">
                {person.name}
              </span>{" "}
              <span className="line-clamp-2 text-xs text-muted-foreground">
                {t(person.guest ? "guestInGroups" : "inGroups", {
                  groups: groupNames(person.groups),
                })}
              </span>
            </span>{" "}
            {person.totals.length > 0 && (
              <PersonFigures
                totals={person.totals}
                className="max-w-[55%] shrink-0"
              />
            )}
          </IntentLink>
        </li>
      ))}
    </ul>
  );
}
