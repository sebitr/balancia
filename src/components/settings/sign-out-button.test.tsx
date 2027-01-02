import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import { redirect } from "next/navigation";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { SignOutButton } from "./sign-out-button";
import { DangerCard } from "./danger-card";
import { SignOutSheet } from "./sign-out-sheet";

/**
 * Signing out of a device somebody else may pick up next.
 *
 * Two things are pinned here. What the sheet says before the tap: entries that
 * have not reached the server yet exist only on this device, and signing out
 * deletes them, so the count is spelled out while "Stay signed in" is still
 * there to press. And what the tap does, in order: the server ends the session
 * first, forgetting this browser's push subscription in the same request, and
 * only then does the device forget, the browser unsubscribe, and the action
 * redirect. With no server, nothing at all is touched and the sheet says so.
 *
 * The push step runs for real against a stand-in service worker, so these
 * pin what reaches the server — this browser's endpoint — and not only that a
 * function was called.
 */

const { countQueued, forgetDevice, signOutAction, deleteAccountAction } =
  vi.hoisted(() => ({
    countQueued: vi.fn<() => Promise<number>>(),
    forgetDevice: vi.fn<() => Promise<void>>(),
    signOutAction: vi.fn<() => Promise<void>>(),
    deleteAccountAction: vi.fn(),
  }));

vi.mock("@/lib/offline/outbox", () => ({
  countQueued: () => countQueued(),
  subscribeToOutbox: () => () => {},
}));
vi.mock("@/lib/offline/forget", () => ({
  forgetDevice: () => forgetDevice(),
}));
// The list of groups the sidebar keeps for the length of the page: nothing
// reloads it on the way out, so the next account to sign in would be drawn it.
vi.mock("@/components/layout/known-groups", () => ({
  forgetKnownGroups: () => steps.push("forget groups"),
}));
vi.mock("@/modules/auth/actions", () => ({
  signOutAction: () => signOutAction(),
  deleteAccountAction: (input: unknown) => deleteAccountAction(input),
}));
vi.mock("next/navigation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/navigation")>()),
  useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

const steps: string[] = [];
let fetchMock: ReturnType<typeof vi.fn>;
let unsubscribe: ReturnType<typeof vi.fn>;

const assign = vi.fn();

const ENDPOINT = "https://push.example.test/send/abc123";

/**
 * What `navigator.serviceWorker` answers. jsdom has none, so it is defined
 * on the real navigator for each test and taken away after.
 */
function serviceWorker(value: unknown) {
  Object.defineProperty(window.navigator, "serviceWorker", {
    value,
    configurable: true,
  });
}

/** A browser that has push turned on for whoever is signed in. */
function subscribedBrowser() {
  unsubscribe = vi.fn(async () => {
    steps.push("unsubscribe");
    return true;
  });
  serviceWorker({
    getRegistration: async () => ({
      pushManager: {
        getSubscription: async () => ({ endpoint: ENDPOINT, unsubscribe }),
      },
    }),
  });
}

beforeEach(() => {
  steps.length = 0;
  assign.mockReset();
  vi.stubGlobal("location", { ...window.location, assign });
  subscribedBrowser();
  countQueued.mockReset().mockResolvedValue(0);
  forgetDevice.mockReset().mockImplementation(async () => {
    steps.push("forget");
  });
  signOutAction.mockReset().mockImplementation(async () => {
    steps.push("action");
  });
  deleteAccountAction.mockReset();
  fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    steps.push(`${init?.method ?? "GET"} ${url}`);
    return Response.json({ ok: true });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(window.navigator, "serviceWorker");
});

async function openSheet() {
  const user = userEvent.setup();
  renderWithIntl(<SignOutButton />);
  await user.click(screen.getByRole("button", { name: "Sign out" }));
  const dialog = await screen.findByRole("alertdialog");
  return { user, dialog };
}

async function confirm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getAllByRole("button", { name: "Sign out" }).at(-1)!);
}

describe("SignOutButton", () => {
  it("promises the usual return on a real instance", async () => {
    await openSheet();
    expect(
      within(screen.getByRole("alertdialog")).getByText(
        /You will need your passkey or password to come back/,
      ),
    ).toBeInTheDocument();
  });

  it("says the visit ends, on the demo, where there is no passkey to come back with", async () => {
    const user = userEvent.setup();
    renderWithIntl(<SignOutButton demo />);
    await user.click(screen.getByRole("button", { name: "Sign out" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(
      within(dialog).getByText(
        "This demo ends when you sign out. Create an account to keep a group.",
      ),
    ).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent("passkey");
  });

  it("asks plainly when nothing is waiting to be sent", async () => {
    await openSheet();

    await waitFor(() => expect(countQueued).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("says how many entries signing out would delete", async () => {
    countQueued.mockResolvedValue(2);
    await openSheet();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "2 changes on this device have not synced yet, and signing out deletes them.",
    );
  });

  it("names one entry as one", async () => {
    countQueued.mockResolvedValue(1);
    await openSheet();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "1 change on this device has not synced yet, and signing out deletes it.",
    );
  });

  it("leaves everything in place for somebody who stays signed in", async () => {
    countQueued.mockResolvedValue(2);
    const { user } = await openSheet();
    await screen.findByRole("alert");

    await user.click(screen.getByRole("button", { name: "Stay signed in" }));

    expect(forgetDevice).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(signOutAction).not.toHaveBeenCalled();
  });

  it("ends the session, then clears the device, stops push and redirects", async () => {
    const { user } = await openSheet();

    await confirm(user);

    await waitFor(() =>
      expect(steps).toEqual([
        // One request, while the session still exists: the server removes
        // its record of this device as the account that owns it.
        "DELETE /api/auth/session",
        "forget groups",
        "forget",
        "unsubscribe",
        "action",
      ]),
    );
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      pushEndpoint: ENDPOINT,
    });
  });

  it("still signs out when the browser will not let go of push", async () => {
    unsubscribe.mockRejectedValue(new Error("InvalidStateError"));
    const { user } = await openSheet();

    await confirm(user);

    await waitFor(() => expect(signOutAction).toHaveBeenCalledOnce());
  });

  it("signs out without a push step on a browser with no service worker", async () => {
    // A development server or plain HTTP: no worker was ever registered, so
    // there is no subscription to remove — and nothing to wait on.
    serviceWorker({ getRegistration: async () => undefined });
    const { user } = await openSheet();

    await confirm(user);

    await waitFor(() =>
      expect(steps).toEqual([
        "DELETE /api/auth/session",
        "forget groups",
        "forget",
        "action",
      ]),
    );
  });
});

describe("signing out when the server cannot end the session", () => {
  const sentence =
    "Signing out did not work, so you are still signed in. Try again in a moment.";

  async function expectNothingTouched() {
    expect(await screen.findByRole("alert")).toHaveTextContent(sentence);
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();
    expect(forgetDevice).not.toHaveBeenCalled();
    expect(steps).not.toContain("forget groups");
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(signOutAction).not.toHaveBeenCalled();
  }

  it("leaves everything in place with no connection, and says so", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { user } = await openSheet();

    await confirm(user);

    await expectNothingTouched();
  });

  it("does the same when the server answers with an error", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ error: "No." }, { status: 500 }),
    );
    const { user } = await openSheet();

    await confirm(user);

    await expectNothingTouched();
  });

  it("does not take a login page in the way for an answer", async () => {
    fetchMock.mockImplementation(
      async () => new Response("<html>Accept the terms</html>"),
    );
    const { user } = await openSheet();

    await confirm(user);

    await expectNothingTouched();
  });

  it.each([
    [
      "a page",
      () => new Response("<html>Sign in first</html>", { status: 401 }),
    ],
    [
      "its own JSON",
      () => Response.json({ error: "Unauthorized" }, { status: 401 }),
    ],
  ])(
    "does not take a login proxy's 401, with %s, for being signed out",
    async (_, answer) => {
      fetchMock.mockImplementation(async () => answer());
      const { user } = await openSheet();

      await confirm(user);

      await expectNothingTouched();
    },
  );

  /** A connection that answers nothing until the wait is called off. */
  function hangingConnection() {
    const timeouts: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      timeouts.push(controller);
      return controller.signal;
    });
    fetchMock.mockImplementation(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () =>
            reject(new DOMException("Timed out", "TimeoutError")),
          );
        }),
    );
    return {
      /** Lets each request in turn run out of time. */
      async giveUp() {
        for (let i = 0; i < 2; i += 1) {
          await waitFor(() => expect(timeouts.length).toBeGreaterThan(i));
          timeouts[i]!.abort();
        }
      },
    };
  }

  it("cannot be walked away from while it is under way, and ends on its own", async () => {
    const connection = hangingConnection();
    const { user, dialog } = await openSheet();

    await confirm(user);

    const stay = within(dialog).getByRole("button", { name: "Stay signed in" });
    expect(stay).toBeDisabled();
    await user.keyboard("{Escape}");
    expect(screen.getByRole("alertdialog")).toBeInTheDocument();

    await connection.giveUp();

    await expectNothingTouched();
    expect(stay).toBeEnabled();
  });

  it("does not wait for ever on the redirect either", async () => {
    // The session is over by then, so the sheet, which cannot be closed, must
    // still come to an end.
    const timeouts: AbortController[] = [];
    vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const controller = new AbortController();
      timeouts.push(controller);
      return controller.signal;
    });
    signOutAction.mockImplementation(() => new Promise<void>(() => {}));
    const { user } = await openSheet();
    await confirm(user);
    await waitFor(() => expect(signOutAction).toHaveBeenCalledOnce());

    timeouts.at(-1)!.abort();

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
  });

  it("starts clean when the sheet is opened again", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const user = userEvent.setup();
    const sheet = (open: boolean) => (
      <SignOutSheet open={open} onOpenChange={() => {}} />
    );
    const { rerender } = renderWithIntl(sheet(true));
    await confirm(user);
    await screen.findByRole("alert");

    // Closed and reopened by whoever holds it, not by the sheet's own buttons.
    rerender(sheet(false));
    rerender(sheet(true));

    await screen.findByRole("alertdialog");
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it("signs out on the next try, once the server answers", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { user } = await openSheet();
    await confirm(user);
    await screen.findByRole("alert");

    await confirm(user);

    await waitFor(() => expect(signOutAction).toHaveBeenCalledOnce());
    expect(forgetDevice).toHaveBeenCalledOnce();
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it("forgets the failure once the sheet is closed", async () => {
    fetchMock.mockRejectedValue(new TypeError("Failed to fetch"));
    const { user, dialog } = await openSheet();
    await confirm(user);
    await screen.findByRole("alert");

    await user.click(
      within(dialog).getByRole("button", { name: "Stay signed in" }),
    );
    await user.click(screen.getByRole("button", { name: "Sign out" }));

    await screen.findByRole("alertdialog");
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it.each([
    ["signed out", () => Response.json({ code: "signedOut" }, { status: 401 })],
    ["only a guest", () => Response.json({ user: null, guest: {} })],
  ])(
    "carries on when only the answer was lost and the server says %s",
    async (_, whoAmI) => {
      fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
        steps.push(`${init?.method ?? "GET"} ${url}`);
        if (init?.method !== "DELETE") return whoAmI();
        if (steps.length === 1) throw new TypeError("Failed to fetch");
        return Response.json({ ok: true });
      });
      const { user } = await openSheet();

      await confirm(user);

      await waitFor(() =>
        expect(steps).toEqual([
          "DELETE /api/auth/session",
          "GET /api/auth/session",
          // Again, for the header the lost answer carried.
          "DELETE /api/auth/session",
          "forget groups",
          "forget",
          "unsubscribe",
          "action",
        ]),
      );
    },
  );

  it("treats Next's redirect as the success it is", async () => {
    signOutAction.mockImplementation(async () => {
      redirect("/");
    });
    const { user } = await openSheet();

    await confirm(user);

    await waitFor(() => expect(signOutAction).toHaveBeenCalledOnce());
    expect(assign).not.toHaveBeenCalled();
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });

  it("leaves by a full load when the redirect action fails after the session ended", async () => {
    signOutAction.mockRejectedValue(new TypeError("Failed to fetch"));
    const { user } = await openSheet();

    await confirm(user);

    await waitFor(() => expect(assign).toHaveBeenCalledWith("/"));
    expect(forgetDevice).toHaveBeenCalledOnce();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(screen.queryByText(sentence)).not.toBeInTheDocument();
  });
});

describe("DangerCard", () => {
  it("gives the Account screen's sign-out the same warning", async () => {
    countQueued.mockResolvedValue(3);
    const user = userEvent.setup();
    renderWithIntl(<DangerCard email="ada@example.com" />);

    await user.click(screen.getByRole("button", { name: "Sign out" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "3 changes on this device have not synced yet",
    );
  });

  it("clears the device and stops push once the account is gone", async () => {
    deleteAccountAction.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderWithIntl(<DangerCard email="ada@example.com" />);

    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.type(
      screen.getByLabelText("Type your email address to confirm"),
      "ada@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Delete my account permanently" }),
    );

    // The account's push rows went with it; the server's half answers with
    // nothing to do, and the browser's half is what kills the endpoint.
    await waitFor(() =>
      expect(steps).toEqual([
        "forget groups",
        "forget",
        "DELETE /api/push/subscriptions",
        "unsubscribe",
        "DELETE /api/auth/session",
      ]),
    );
  });

  it("clears nothing when the account could not be deleted", async () => {
    deleteAccountAction.mockResolvedValue({ ok: false, error: "No." });
    const user = userEvent.setup();
    renderWithIntl(<DangerCard email="ada@example.com" />);

    await user.click(screen.getByRole("button", { name: "Delete account" }));
    await user.type(
      screen.getByLabelText("Type your email address to confirm"),
      "ada@example.com",
    );
    await user.click(
      screen.getByRole("button", { name: "Delete my account permanently" }),
    );

    await waitFor(() => expect(deleteAccountAction).toHaveBeenCalledOnce());
    expect(forgetDevice).not.toHaveBeenCalled();
    expect(unsubscribe).not.toHaveBeenCalled();
  });
});

/**
 * Each question answered in its own words.
 *
 * Every sheet here used to offer "Keep it" as the way out, which answered
 * "Sign out of Balancia?" with a riddle. The way out now says what it keeps.
 */
describe("the way out of each account question", () => {
  it("is to stay signed in, when signing out", async () => {
    const { user, dialog } = await openSheet();

    const stay = within(dialog).getByRole("button", { name: "Stay signed in" });
    expect(
      within(dialog).queryByRole("button", { name: "Keep it" }),
    ).toBeNull();

    await user.click(stay);
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(signOutAction).not.toHaveBeenCalled();
  });

  it("is to keep the account, when deleting it", async () => {
    const user = userEvent.setup();
    renderWithIntl(<DangerCard email="ada@example.com" />);

    await user.click(screen.getByRole("button", { name: "Delete account" }));
    const dialog = await screen.findByRole("alertdialog");

    // Said in full, as the group's own deletion says it.
    expect(
      within(dialog).getByRole("button", {
        name: "Delete my account permanently",
      }),
    ).toBeInTheDocument();
    await user.click(
      within(dialog).getByRole("button", { name: "Keep my account" }),
    );

    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
    expect(deleteAccountAction).not.toHaveBeenCalled();
  });

  it("is said in French in French", async () => {
    const user = userEvent.setup();
    renderWithIntl(<DangerCard email="ada@example.com" />, { locale: "fr" });

    await user.click(screen.getByRole("button", { name: "Se déconnecter" }));
    expect(
      await screen.findByRole("button", { name: "Rester sur ce compte" }),
    ).toBeInTheDocument();
  });
});
