import { describe, expect, it } from "vitest";
import {
  fragmentParams,
  personReturnOf,
  RESUME_PARAM,
  SHEET_PARAM,
  sheetOf,
  TYPE_PARAM,
  typeOf,
  withFragment,
} from "./drawer-fragment";

/**
 * The drawer's parameters live after the `#`, and these are the two helpers
 * every link into the drawer goes through to put them there and take them out.
 */

describe("withFragment", () => {
  it("writes the parameters after a hash, never after a question mark", () => {
    expect(withFragment("/groups/g1/expenses/new", { draft: "1" })).toBe(
      "/groups/g1/expenses/new#draft=1",
    );
    expect(
      withFragment("/groups/g1/expenses/new", "cat=food&q=h%C3%B4tel"),
    ).toBe("/groups/g1/expenses/new#cat=food&q=h%C3%B4tel");
  });

  it("leaves a path alone when there is nothing to say", () => {
    expect(withFragment("/groups/g1/expenses/new", "")).toBe(
      "/groups/g1/expenses/new",
    );
    expect(withFragment("/groups/g1/expenses/new", {})).toBe(
      "/groups/g1/expenses/new",
    );
  });

  /**
   * An edit URL arrives carrying the list's filters, and the saved-entry toast
   * adds the sheet it links to on top of them. Two `#`s would be a broken URL,
   * and dropping the filters would lose the reader's way back to their list.
   */
  it("merges with a fragment the path already carries", () => {
    expect(
      withFragment("/groups/g1/expenses/e1/edit#cat=food&cat=drink", {
        [SHEET_PARAM]: "split",
      }),
    ).toBe("/groups/g1/expenses/e1/edit#cat=food&cat=drink&sheet=split");
  });

  it("replaces every value of a parameter it names again", () => {
    expect(
      withFragment("/x#cat=food&cat=drink&q=a", new URLSearchParams("cat=tea")),
    ).toBe("/x#q=a&cat=tea");
  });
});

describe("fragmentParams", () => {
  it("reads the fragment with or without its hash", () => {
    expect(fragmentParams("#draft=1").get(RESUME_PARAM)).toBe("1");
    expect(fragmentParams("draft=1").get(RESUME_PARAM)).toBe("1");
    expect([...fragmentParams("")]).toEqual([]);
  });

  it("round-trips what withFragment wrote", () => {
    const href = withFragment("/groups/g1/expenses/new", {
      settleFrom: "seb",
      settleTo: "amélie",
      settleIn: "EUR",
    });
    const params = fragmentParams(new URL(href, "https://x.test").hash);

    expect(params.get("settleTo")).toBe("amélie");
    expect(params.get("settleIn")).toBe("EUR");
  });
});

describe("sheetOf", () => {
  it("opens the split sheet, and nothing anybody else typed", () => {
    expect(sheetOf(fragmentParams("#sheet=split"))).toBe("split");
    expect(sheetOf(fragmentParams("#sheet=payer"))).toBeUndefined();
    expect(sheetOf(fragmentParams("#"))).toBeUndefined();
  });
});

describe("typeOf", () => {
  it("opens on the Repayment tab, and on nothing anybody else typed", () => {
    expect(typeOf(fragmentParams(`#${TYPE_PARAM}=settle`))).toBe("settle");
    expect(typeOf(fragmentParams(`#${TYPE_PARAM}=income`))).toBeUndefined();
    expect(typeOf(fragmentParams(`#${TYPE_PARAM}=`))).toBeUndefined();
    expect(typeOf(fragmentParams(""))).toBeUndefined();
  });
});

describe("personReturnOf", () => {
  const of = (query: string) => personReturnOf(new URLSearchParams(query));

  it("names the page of the person a repayment was started from", () => {
    expect(of("type=settle&person=3f0c1d52-9a5e-4c55-8f0f-6b1d2c3e4f50")).toBe(
      "/people/3f0c1d52-9a5e-4c55-8f0f-6b1d2c3e4f50",
    );
  });

  it("is nothing for a link that says nothing", () => {
    expect(of("type=settle")).toBeNull();
    expect(of("person=")).toBeNull();
  });

  /** A link is something anybody can write: it picks a person, not a site. */
  it("never goes to an address somebody wrote into the link", () => {
    expect(of("person=//example.com")).toBeNull();
    expect(of("person=../groups/new")).toBeNull();
    expect(
      of("person=3f0c1d52-9a5e-4c55-8f0f-6b1d2c3e4f50/../../logout"),
    ).toBeNull();
  });
});
