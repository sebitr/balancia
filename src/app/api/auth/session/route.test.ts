// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Sign-out's answer, and the one header on it.
 *
 * The web calls this before its Server Action precisely because an action
 * cannot set a response header, so the header is the thing worth pinning —
 * and that it is `"cache"` alone. `"storage"` would unregister the service
 * worker, taking the offline screen with it for whoever uses the device next;
 * what it would take of the person signing out, the page has already taken.
 */

const {
  readSessionCookie,
  clearSessionCookie,
  clearGuestOffer,
  resolveSession,
  revokeSession,
  deleteSubscription,
} = vi.hoisted(() => ({
  readSessionCookie: vi.fn<() => Promise<string | null>>(),
  clearSessionCookie: vi.fn<() => Promise<void>>(),
  clearGuestOffer: vi.fn<() => Promise<void>>(),
  resolveSession:
    vi.fn<(token: string) => Promise<{ userId: string } | null>>(),
  revokeSession: vi.fn<(token: string) => Promise<void>>(),
  deleteSubscription:
    vi.fn<(userId: string, endpoint: string) => Promise<boolean>>(),
}));

vi.mock("@/modules/auth/cookies", () => ({
  readSessionCookie: () => readSessionCookie(),
  clearSessionCookie: () => clearSessionCookie(),
  clearGuestOffer: () => clearGuestOffer(),
  setSessionCookie: vi.fn(),
}));
vi.mock("@/lib/security/actor", () => ({
  getCurrentActor: async () => null,
  getClientIp: async () => "127.0.0.1",
}));
vi.mock("@/modules/notifications/subscriptions", () => ({
  deleteSubscription: (userId: string, endpoint: string) =>
    deleteSubscription(userId, endpoint),
}));
vi.mock("@/modules/auth/sessions", () => ({
  resolveSession: (token: string) => resolveSession(token),
  revokeSession: (token: string) => revokeSession(token),
}));

const { DELETE, GET } = await import("./route");

beforeEach(() => {
  readSessionCookie.mockReset();
  clearSessionCookie.mockReset().mockResolvedValue(undefined);
  revokeSession.mockReset().mockResolvedValue(undefined);
  clearGuestOffer.mockReset().mockResolvedValue(undefined);
  resolveSession.mockReset().mockResolvedValue({ userId: "u1" });
  deleteSubscription.mockReset().mockResolvedValue(true);
});

function signOutRequest(body: unknown) {
  return new Request("http://localhost/api/auth/session", {
    method: "DELETE",
    body: JSON.stringify(body),
  });
}

describe("DELETE /api/auth/session", () => {
  it("revokes the session and asks the browser to drop its cache", async () => {
    readSessionCookie.mockResolvedValue("token");

    const response = await DELETE(
      new Request("http://localhost/api/auth/session"),
    );

    expect(response.status).toBe(200);
    expect(revokeSession).toHaveBeenCalledWith("token");
    expect(clearSessionCookie).toHaveBeenCalledOnce();
    expect(response.headers.get("Clear-Site-Data")).toBe('"cache"');
  });

  it("answers the same with no session, as after an account is deleted", async () => {
    readSessionCookie.mockResolvedValue(null);

    const response = await DELETE(
      new Request("http://localhost/api/auth/session"),
    );

    expect(response.status).toBe(200);
    expect(revokeSession).not.toHaveBeenCalled();
    expect(response.headers.get("Clear-Site-Data")).toBe('"cache"');
  });

  it("forgets this browser's push subscription as the account signing out", async () => {
    readSessionCookie.mockResolvedValue("token");

    await DELETE(signOutRequest({ pushEndpoint: "https://push.test/abc" }));

    expect(deleteSubscription).toHaveBeenCalledWith(
      "u1",
      "https://push.test/abc",
    );
    expect(clearGuestOffer).toHaveBeenCalledOnce();
  });

  it("leaves push alone when the session could not be ended", async () => {
    readSessionCookie.mockResolvedValue("token");
    revokeSession.mockRejectedValue(new Error("database is down"));

    const response = await DELETE(
      signOutRequest({ pushEndpoint: "https://push.test/abc" }),
    );

    expect(response.status).toBe(500);
    expect(deleteSubscription).not.toHaveBeenCalled();
  });

  it("still signs out when the subscription could not be removed", async () => {
    readSessionCookie.mockResolvedValue("token");
    deleteSubscription.mockRejectedValue(new Error("database is down"));

    const response = await DELETE(
      signOutRequest({ pushEndpoint: "https://push.test/abc" }),
    );

    expect(response.status).toBe(200);
    expect(revokeSession).toHaveBeenCalledWith("token");
  });
});

describe("GET /api/auth/session", () => {
  it("says in its own words that nobody is signed in", async () => {
    // A login proxy in front of the instance answers 401 too; only this body
    // tells the web that the session really is over.
    const response = await GET();

    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "signedOut" });
  });
});
