import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createDateFormatter, DEFAULT_DATE_FORMAT } from "@/i18n/format";
import type { RestoredGroup } from "@/modules/backup/restore";
import { renderWithIntl } from "../../../../tests/helpers/intl";
import { RestoreCopySheet } from "./restore-copy-sheet";

/**
 * "Restore as a new group", asked once.
 *
 * The sheet suggests a name and a place, says what will and will not come
 * back — the receipts part from the server, which is the only one that
 * knows — and makes the group only when the answer is yes.
 */

const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, refresh: vi.fn(), replace: vi.fn() }),
}));

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  push.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const BACKUP_MADE = "2026-10-09T03:30:00.000Z";

const GROUP: RestoredGroup = {
  id: "g1",
  name: "Lisbon trip",
  expenseCount: 3,
  settlementCount: 1,
  participantCount: 3,
  exportedAt: BACKUP_MADE,
  people: [
    { id: "p-ben", displayName: "Ben", role: "member", removed: false },
    { id: "p-ada", displayName: "Ada", role: "owner", removed: false },
    { id: "p-cleo", displayName: "Cléo", role: "guest", removed: true },
  ],
  recurringCount: 2,
  receiptCount: 3,
  json: '{"balancia":{"exportVersion":1}}',
  fileName: "balancia-lisbon-trip.json",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

const PREVIEW = {
  ok: true,
  receipts: { total: 3, available: 1 },
  recurring: 2,
  recurringSkipped: 0,
};

/** The server answers the look first, then the restore. */
function serverAnswers(preview: Response, restore?: Response) {
  fetchMock.mockImplementation(async (_url, init) => {
    const body = JSON.parse(String(init?.body)) as { preview: boolean };
    if (body.preview) return preview.clone();
    return (restore ?? json({ ok: true, groupId: "copy-1" }, 201)).clone();
  });
}

function renderSheet(locale: "en" | "fr" = "en") {
  const onOpenChange = vi.fn();
  const user = userEvent.setup();
  renderWithIntl(
    <RestoreCopySheet
      group={GROUP}
      backupCreatedAt={BACKUP_MADE}
      open
      onOpenChange={onOpenChange}
    />,
    { area: "backup", locale },
  );
  return { user, onOpenChange };
}

const confirmButton = () =>
  screen.getByRole("button", { name: "Restore as a new group" });

const day = createDateFormatter({
  dateFormat: DEFAULT_DATE_FORMAT,
  formatLocale: "en",
  timeZone: "UTC",
}).at(BACKUP_MADE);

describe("RestoreCopySheet", () => {
  it("suggests the name with the backup's date, and the owner's place", async () => {
    serverAnswers(json(PREVIEW));
    renderSheet();

    expect(
      await screen.findByRole("alertdialog", { name: "Restore “Lisbon trip”" }),
    ).toBeInTheDocument();
    expect(screen.getByLabelText("Name of the new group")).toHaveValue(
      `Lisbon trip (${day})`,
    );
    const you = screen.getByLabelText("Which one is you?");
    expect(you).toHaveValue("p-ada");
    // Who left is not somebody a restorer can be.
    expect(
      within(you)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Ben", "Ada"]);
    expect(you).toHaveAccessibleDescription(/linked to your account/);
  });

  it("says what comes back and what does not, receipts as the server counts them", async () => {
    serverAnswers(json(PREVIEW));
    renderSheet();

    await waitFor(() => expect(confirmButton()).toBeEnabled());
    expect(
      screen.getByText(/^4 entries, each with its split/),
    ).toBeInTheDocument();
    expect(screen.getByText(/^3 people, and who had left/)).toBeInTheDocument();
    expect(screen.getByText("1 receipt")).toBeInTheDocument();
    expect(
      screen.getByText(/^2 recurring expenses come back paused/),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/^2 of 3 receipts: they are no longer on this server/),
    ).toBeInTheDocument();
    expect(
      screen.getByText("Invitation links. Send new ones from People."),
    ).toBeInTheDocument();
  });

  it("asks the server with the group alone, and writes nothing to look", async () => {
    serverAnswers(json(PREVIEW));
    renderSheet();

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("/api/backup/restore");
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toEqual({
      preview: true,
      you: "p-ada",
      name: "",
      group: { balancia: { exportVersion: 1 } },
    });
  });

  it("holds Restore until it knows what would come back", async () => {
    let answer: (response: Response) => void = () => undefined;
    fetchMock.mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    renderSheet();

    expect(confirmButton()).toBeDisabled();
    expect(
      screen.getAllByText("Checking which receipts are still on this server…")
        .length,
    ).toBeGreaterThan(0);
    answer(json(PREVIEW));
    await waitFor(() => expect(confirmButton()).toBeEnabled());
  });

  it("makes the group with the answers given, and goes to it", async () => {
    serverAnswers(json(PREVIEW));
    const { user, onOpenChange } = renderSheet();
    await waitFor(() => expect(confirmButton()).toBeEnabled());

    const name = screen.getByLabelText("Name of the new group");
    await user.clear(name);
    await user.type(name, "Lisbon, as it was");
    await user.selectOptions(
      screen.getByLabelText("Which one is you?"),
      "p-ben",
    );
    await user.click(confirmButton());

    await waitFor(() => expect(push).toHaveBeenCalledWith("/groups/copy-1"));
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
      preview: false,
      you: "p-ben",
      name: "Lisbon, as it was",
      group: { balancia: { exportVersion: 1 } },
    });
  });

  it("will not restore without a name", async () => {
    serverAnswers(json(PREVIEW));
    const { user } = renderSheet();
    await waitFor(() => expect(confirmButton()).toBeEnabled());

    await user.clear(screen.getByLabelText("Name of the new group"));
    expect(confirmButton()).toBeDisabled();
  });

  it("says a file that does not add up cannot be restored, before the press", async () => {
    serverAnswers(json({ ok: false, code: "invalid" }, 422));
    renderSheet();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Something in this group does not add up",
    );
    expect(confirmButton()).toBeDisabled();
  });

  it("asks for a newer Balancia for a group saved by one", async () => {
    serverAnswers(json({ ok: false, code: "too-new" }, 422));
    renderSheet();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "saved by a newer Balancia",
    );
  });

  it("stays open and says why when the restore itself is refused", async () => {
    serverAnswers(json(PREVIEW), json({ ok: false, code: "failed" }, 500));
    const { user, onOpenChange } = renderSheet();
    await waitFor(() => expect(confirmButton()).toBeEnabled());

    await user.click(confirmButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The group could not be restored. Try again.",
    );
    expect(push).not.toHaveBeenCalled();
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
  });

  it("still lets a restore be tried when the look could not be had", async () => {
    fetchMock.mockRejectedValueOnce(new TypeError("offline"));
    fetchMock.mockResolvedValueOnce(json({ ok: true, groupId: "copy-2" }, 201));
    const { user } = renderSheet();

    await waitFor(() => expect(confirmButton()).toBeEnabled());
    await user.click(confirmButton());
    await waitFor(() => expect(push).toHaveBeenCalledWith("/groups/copy-2"));
  });

  it("names the way out for what it keeps", async () => {
    serverAnswers(json(PREVIEW));
    renderSheet();
    expect(
      await screen.findByRole("button", { name: "Don’t restore" }),
    ).toBeInTheDocument();
  });

  it("finds every word it needs in French", async () => {
    serverAnswers(json(PREVIEW));
    renderSheet("fr");

    expect(
      await screen.findByRole("alertdialog", {
        name: "Restaurer « Lisbon trip »",
      }),
    ).toBeInTheDocument();
    // Matched loosely, as Testing Library folds the space; the label itself
    // is checked to carry the no-break one French puts before "?".
    const you = screen.getByLabelText(/^Qui es-tu\s\?$/);
    expect(you).toHaveValue("p-ada");
    expect(document.querySelector(`label[for="${you.id}"]`)?.textContent).toBe(
      "Qui es-tu\u00a0?",
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Restaurer en nouveau groupe" }),
      ).toBeEnabled(),
    );
    expect(
      screen.getByText(/^2 dépenses récurrentes reviennent en pause/),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/cloudBackup\./);
  });
});
