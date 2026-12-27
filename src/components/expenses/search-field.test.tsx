import { useState } from "react";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { SearchField } from "./search-field";

/**
 * The field against the list it is ahead of.
 *
 * `List` notes, each time it is drawn for a search, what the page already
 * shows: the field's text, and whether its clear button has come, which only
 * a drawn letter brings. Both have to be there before the list is.
 */
function harness() {
  const seen: { query: string; field: string; clearable: boolean }[] = [];
  function List({ query }: { query: string }) {
    if (query !== "") {
      seen.push({
        query,
        field: screen.getByRole<HTMLInputElement>("searchbox").value,
        clearable: screen.queryByRole("button", { name: /clear/i }) !== null,
      });
    }
    return <p>{query === "" ? "everything" : `matching ${query}`}</p>;
  }
  function Screen() {
    const [query, setQuery] = useState("");
    return (
      <>
        <SearchField query={query} onSearch={setQuery} />
        <button onClick={() => setQuery("")}>elsewhere</button>
        <List query={query} />
      </>
    );
  }
  return { Screen, seen };
}

const field = () => screen.getByRole("searchbox");

describe("SearchField", () => {
  it("shows a letter before the list is drawn for it", async () => {
    const { Screen, seen } = harness();
    renderWithIntl(<Screen />);

    await userEvent.type(field(), "h");

    expect(seen[0]).toEqual({ query: "h", field: "h", clearable: true });
    expect(screen.getByText("matching h")).toBeVisible();
  });

  it("keeps every letter, and ends on the list for all of them", async () => {
    const { Screen } = harness();
    renderWithIntl(<Screen />);

    await userEvent.type(field(), "groceries");

    expect(field()).toHaveValue("groceries");
    expect(screen.getByText("matching groceries")).toBeVisible();
  });

  it("follows a search changed from somewhere else", async () => {
    const { Screen } = harness();
    renderWithIntl(<Screen />);
    await userEvent.type(field(), "h");

    await userEvent.click(screen.getByRole("button", { name: "elsewhere" }));
    expect(field()).toHaveValue("");
    expect(screen.getByText("everything")).toBeVisible();
  });

  it("clears with one press", async () => {
    const { Screen } = harness();
    renderWithIntl(<Screen />);
    await userEvent.type(field(), "h");

    await userEvent.click(screen.getByRole("button", { name: /clear/i }));
    expect(field()).toHaveValue("");
    expect(screen.getByText("everything")).toBeVisible();
  });
});
