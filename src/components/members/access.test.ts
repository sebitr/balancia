import { describe, expect, it } from "vitest";
import { accessStateOf, hasJoined } from "./access";
import type { PersonView } from "./people-card";

/**
 * How far each person has got with getting in, and so which half of the
 * People screen they are on.
 */

const LINK = {
  createdAt: "2026-08-12T09:00:00.000Z",
  expiresAt: null,
  lastUsedAt: null,
};
const USED = { ...LINK, lastUsedAt: "2026-08-17T09:00:00.000Z" };

function person(overrides: Partial<PersonView>): PersonView {
  return {
    id: "p1",
    name: "Tomás",
    email: "",
    isOwner: false,
    access: "none",
    link: null,
    balances: [],
    ...overrides,
  };
}

describe("accessStateOf", () => {
  it.each([
    ["account", { access: "account" as const }, true],
    ["joined", { access: "link" as const, link: USED }, true],
    ["unopened", { access: "link" as const, link: LINK }, false],
    [
      "lapsed",
      { access: "link" as const, link: { ...LINK, expired: true } },
      false,
    ],
    ["asked", { access: "none" as const, awaitingAnswer: true }, false],
    ["none", { access: "none" as const }, false],
  ])("reads %s", (state, overrides, joined) => {
    expect(accessStateOf(person(overrides))).toBe(state);
    expect(hasJoined(person(overrides))).toBe(joined);
  });

  it("keeps a guest in the group while an account is asked to take their place", () => {
    const guest = person({ access: "link", link: USED, awaitingAnswer: true });

    expect(accessStateOf(guest)).toBe("asked");
    expect(hasJoined(guest)).toBe(true);
  });

  it("does not put out a guest whose link lapsed after they used it", () => {
    const guest = person({ access: "link", link: { ...USED, expired: true } });

    expect(accessStateOf(guest)).toBe("joined");
    expect(hasJoined(guest)).toBe(true);
  });
});
