import { describe, expect, it } from "vitest";
import {
  chooseGuestSession,
  focusGuestGroup,
  holdGuestSession,
  MAX_GUEST_SESSIONS,
  parseGuestCookie,
  releaseGuestGroup,
  serializeGuestCookie,
} from "./guest-device";
import { generateToken } from "./tokens";

/**
 * The list of guest sessions one browser keeps.
 *
 * Each of these is a rule the cookie has to keep for the server's promise to
 * hold: a request that names a group finds exactly one seat there, and never
 * a seat in another group.
 */

const token = () => generateToken().raw;
const held = (groupId: string) => ({ token: token(), groupId });

describe("the guest cookie", () => {
  it("reads a value written before the list existed as a list of one", () => {
    const one = token();
    expect(parseGuestCookie(one)).toEqual([one]);
  });

  it("round-trips a list in its order", () => {
    const tokens = [token(), token(), token()];
    expect(parseGuestCookie(serializeGuestCookie(tokens))).toEqual(tokens);
  });

  it("drops what is not a token and keeps the rest", () => {
    const good = token();
    expect(parseGuestCookie(`garbage.${good}..also bad`)).toEqual([good]);
    expect(parseGuestCookie(undefined)).toEqual([]);
    expect(parseGuestCookie("")).toEqual([]);
  });

  it("keeps a repeated token once, in its first place", () => {
    const [a, b] = [token(), token()];
    expect(parseGuestCookie(serializeGuestCookie([a, b, a]))).toEqual([a, b]);
  });

  it("never reads more than the cap, however long the value", () => {
    const tokens = Array.from({ length: MAX_GUEST_SESSIONS + 5 }, token);
    expect(parseGuestCookie(serializeGuestCookie(tokens))).toEqual(
      tokens.slice(0, MAX_GUEST_SESSIONS),
    );
  });

  it("fits a full list in one cookie with room to spare", () => {
    const full = serializeGuestCookie(
      Array.from({ length: MAX_GUEST_SESSIONS }, token),
    );
    // A browser keeps 4096 bytes for one cookie, name and attributes included.
    expect(full.length).toBeLessThan(1024);
  });
});

describe("adding a session", () => {
  it("puts the new group first and keeps the ones already held", () => {
    const flat = held("flat");
    const ski = held("ski");
    const birthday = held("birthday");

    const { held: next, dropped } = holdGuestSession([ski, flat], birthday);

    expect(next).toEqual([birthday, ski, flat]);
    expect(dropped).toEqual([]);
  });

  it("replaces a session the device already held for the same group", () => {
    const older = held("flat");
    const ski = held("ski");
    const newer = held("flat");

    const { held: next } = holdGuestSession([ski, older], newer);

    // One seat per group: a request for the flat must not find two.
    expect(next).toEqual([newer, ski]);
  });

  it("at the cap, takes the oldest group off this device and says so", () => {
    const full = Array.from({ length: MAX_GUEST_SESSIONS }, (_, index) =>
      held(`group-${index}`),
    );
    const added = held("one-more");

    const { held: next, dropped } = holdGuestSession(full, added);

    expect(next).toHaveLength(MAX_GUEST_SESSIONS);
    expect(next[0]).toBe(added);
    expect(dropped).toEqual([full[MAX_GUEST_SESSIONS - 1]]);
  });
});

describe("removing and focusing", () => {
  it("takes one group off and hands back its session for an undo", () => {
    const flat = held("flat");
    const ski = held("ski");

    expect(releaseGuestGroup([flat, ski], "flat")).toEqual({
      held: [ski],
      released: flat,
    });
    expect(releaseGuestGroup([ski], "flat")).toEqual({
      held: [ski],
      released: null,
    });
  });

  it("moves a held group to the front, and refuses one it does not hold", () => {
    const flat = held("flat");
    const ski = held("ski");
    const birthday = held("birthday");

    expect(focusGuestGroup([flat, ski, birthday], "birthday")).toEqual([
      birthday,
      flat,
      ski,
    ]);
    expect(focusGuestGroup([flat, ski], "somebody-elses")).toBeNull();
  });
});

describe("choosing the session a request acts as", () => {
  const flat = held("flat");
  const ski = held("ski");

  it("is the one for the group the request names", () => {
    expect(chooseGuestSession([flat, ski], "ski")).toBe(ski);
  });

  it("is the first when the request names no group", () => {
    expect(chooseGuestSession([flat, ski])).toBe(flat);
  });

  it("is never a session for another group dressed as the one asked for", () => {
    // A group the device holds nothing for gets the first session, which is
    // for the flat: `authorizeGroup` then refuses it, as it always has.
    const chosen = chooseGuestSession([flat, ski], "strangers");
    expect(chosen?.groupId).toBe("flat");
    expect(chosen?.groupId).not.toBe("strangers");
  });

  it("is nothing when the device holds nothing", () => {
    expect(chooseGuestSession([], "flat")).toBeNull();
  });
});
