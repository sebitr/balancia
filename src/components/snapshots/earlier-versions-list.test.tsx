import { describe, expect, it } from "vitest";
import { render, screen, within } from "@testing-library/react";
import { arrangeVersions } from "@/modules/snapshots/versions";
import en from "../../../messages/en.json";
import {
  EarlierVersionsList,
  type EarlierVersionsWords,
} from "./earlier-versions-list";

/**
 * Frame S1: "Last 30 days", then "Each month"; a day opens, a quiet stretch
 * is one row that does not. The words are the shipped English ones, filled
 * in the way the page fills them.
 */

const ev = en.earlierVersions;
const fill = (message: string, values: Record<string, string>) =>
  message.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? "");

const words: EarlierVersionsWords = {
  intro: ev.pageIntro,
  recent: ev.recent,
  monthly: ev.monthly,
  empty: ev.empty,
  emptyBody: ev.emptyBody,
  off: null,
  notBackup: ev.notBackup,
  entries: (count) => `${count} entries`,
  lastChangedBy: (name, isReader) =>
    isReader ? ev.lastChangedByYou : fill(ev.lastChangedBy, { name }),
  quiet: (from, to, short) =>
    from === to
      ? fill(ev.quietOne, { date: short(from) })
      : fill(ev.quietRange, { from: short(from), to: short(to) }),
};

const dates = {
  day: (value: string) => value,
  short: (value: string) => value,
};

function renderList(
  arranged: ReturnType<typeof arrangeVersions>,
  count: number,
) {
  render(
    <EarlierVersionsList
      basePath="/groups/g1/versions"
      versions={{ ...arranged, count }}
      dates={dates}
      words={words}
    />,
  );
}

describe("EarlierVersionsList", () => {
  it("lists the days under Last 30 days and Each month, each opening its version", () => {
    const versions = [
      {
        id: "v1",
        coversDay: "2026-03-19",
        entryCount: 12,
        lastChangedBy: { name: "Ben", isReader: false },
      },
      {
        id: "v2",
        coversDay: "2026-03-12",
        entryCount: 11,
        lastChangedBy: { name: "Ada", isReader: true },
      },
      { id: "v3", coversDay: "2026-01-31", entryCount: 4, lastChangedBy: null },
    ];
    renderList(arrangeVersions(versions, "2026-03-20", { keeping: true }), 3);

    const recent = screen.getByRole("heading", {
      name: "Last 30 days",
    }).parentElement!;
    const links = within(recent).getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/groups/g1/versions/v1",
      "/groups/g1/versions/v2",
    ]);
    expect(links[0]).toHaveTextContent("12 entries · last change by Ben");
    expect(links[1]).toHaveTextContent("last change by you");
    // The quiet stretch between them is one row, and opens nothing.
    expect(
      within(recent).getByText("No changes from 2026-03-13 to 2026-03-18"),
    ).not.toHaveAttribute("href");

    const monthly = screen.getByRole("heading", {
      name: "Each month",
    }).parentElement!;
    expect(within(monthly).getByRole("link")).toHaveAttribute(
      "href",
      "/groups/g1/versions/v3",
    );
    expect(screen.getByText(/so they are not a backup/)).toBeInTheDocument();
  });

  it("says when the first is kept, with nothing to press (S7)", () => {
    renderList({ recent: [], monthly: [] }, 0);
    expect(
      screen.getByText("The first earlier version is kept tonight."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.queryByRole("heading")).toBeNull();
  });
});
