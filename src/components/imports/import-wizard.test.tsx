import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { MAX_IMPORT_BYTES } from "@/modules/imports/limits";
import type { ImportPreview } from "@/modules/imports/service";
import { ImportWizard } from "./import-wizard";

/**
 * The upload step, on a file too large for the trip to the server.
 *
 * The file travels in a Server Action whose body the framework caps, and past
 * that cap the request dies with a framework error before the import ever
 * sees it. So the wizard measures the file as it is chosen and says what the
 * limit is; and whatever else goes wrong on the way, the reader is told rather
 * than left looking at a button that stopped spinning.
 */

const stageImportAction = vi.fn();
const commitImportAction = vi.fn();

vi.mock("@/modules/imports/actions", () => ({
  stageImportAction: (...args: unknown[]) => stageImportAction(...args),
  commitImportAction: (...args: unknown[]) => commitImportAction(...args),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

beforeEach(() => {
  stageImportAction.mockReset();
  commitImportAction.mockReset();
});

const TOO_LARGE =
  "That file is larger than 1 MB, the most one import can read.";

function exportOf(bytes: number): File {
  return new File(["x".repeat(bytes)], "splitwise.csv", { type: "text/csv" });
}

function previewOf(over: Partial<ImportPreview> = {}): ImportPreview {
  return {
    importRunId: "run-1",
    format: "splitwise_csv",
    fileName: "splitwise.csv",
    rowsTotal: 2,
    duplicateCount: 0,
    expenseCount: 2,
    settlementCount: 0,
    currencies: ["EUR"],
    sourceParticipants: ["Ada Lovelace", "Blaise"],
    warnings: [],
    detected: {},
    groupParticipants: [{ id: "p-ada", displayName: "Ada" }],
    suggestedMapping: {},
    you: { id: "p-ada", likely: null },
    ...over,
  };
}

async function choose(file: File) {
  const user = userEvent.setup();
  renderWithIntl(<ImportWizard groupId="group-1" />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  await user.upload(input, file);
  return { user, input };
}

describe("ImportWizard upload", () => {
  it("shows its own button and the chosen file's name, not the browser's wording", async () => {
    await choose(exportOf(10));
    expect(
      screen.getByRole("button", { name: "Choose a file" }),
    ).toBeInTheDocument();
    expect(screen.queryByText("No file chosen")).not.toBeInTheDocument();
    expect(screen.getByText("splitwise.csv")).toBeInTheDocument();
  });

  it("says how large a file it takes", () => {
    renderWithIntl(<ImportWizard groupId="group-1" />);
    expect(screen.getByText(/up to 1 MB/)).toBeInTheDocument();
  });

  it("refuses a file between 1 and 10 MiB as it is chosen, and says why", async () => {
    const { user, input } = await choose(exportOf(2 * 1024 * 1024));

    expect(screen.getByText(TOO_LARGE)).toBeInTheDocument();
    // Cleared, so the required field keeps the form from sending it anyway.
    expect(input.value).toBe("");
    await user.click(screen.getByRole("button", { name: "Read the file" }));
    expect(stageImportAction).not.toHaveBeenCalled();
  });

  it("takes a file right at the limit", async () => {
    await choose(exportOf(MAX_IMPORT_BYTES));
    expect(screen.queryByText(TOO_LARGE)).not.toBeInTheDocument();
  });

  it("says the file could not be read when the request itself fails", async () => {
    stageImportAction.mockRejectedValue(new Error("Body exceeded 1 MB limit"));
    const { input } = await choose(exportOf(10));

    // Submitted directly: jsdom does not count a file set by the test as
    // filling a required input, so a click would stop at validation.
    fireEvent.submit(input.form!);

    expect(
      await screen.findByText("That file could not be read."),
    ).toBeInTheDocument();
    expect(stageImportAction).toHaveBeenCalledTimes(1);
  });
});

describe("ImportWizard's guide", () => {
  it("says it reads a Spliit group, and which of Spliit's two exports", () => {
    renderWithIntl(<ImportWizard groupId="group-1" />);
    expect(
      screen.getByText(/a Spliit group’s JSON export/),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", {
        name: "Spliit: one group, as JSON",
        hidden: true,
      }),
    ).toBeInTheDocument();
    expect(screen.getByText("Export to JSON")).toBeInTheDocument();
  });
});

describe("ImportWizard in another language", () => {
  it("explains where the file comes from in the reader's own", () => {
    renderWithIntl(<ImportWizard groupId="group-1" />, { locale: "fr" });
    expect(screen.getByText("Une sauvegarde Balancia")).toBeInTheDocument();
    expect(screen.queryByText(/Export the group/)).not.toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "secure.splitwise.com" }),
    ).toHaveAttribute("href", "https://secure.splitwise.com");
  });

  it("says what was left out in the reader's own", async () => {
    stageImportAction.mockResolvedValue({
      ok: true,
      data: previewOf({
        warnings: [
          {
            rowNumber: 3,
            code: "currency",
            params: { currency: "XYZ" },
            message: "Skipped a row with an unsupported currency",
            detail: "XYZ",
          },
        ],
      }),
    });
    renderWithIntl(<ImportWizard groupId="group-1" />, { locale: "fr" });
    fireEvent.submit(document.querySelector("form")!);

    expect(
      await screen.findByText(/sa devise n’est pas prise en charge \(XYZ\)/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Skipped/)).not.toBeInTheDocument();
  });
});

describe("ImportWizard, on who the reader is in the file", () => {
  async function preview(over: Partial<ImportPreview>) {
    stageImportAction.mockResolvedValue({ ok: true, data: previewOf(over) });
    commitImportAction.mockResolvedValue({
      ok: true,
      data: { imported: 2, skipped: 0, failed: 0, participantsCreated: 1 },
    });
    renderWithIntl(<ImportWizard groupId="group-1" />);
    fireEvent.submit(document.querySelector("form")!);
    await screen.findByRole("button", { name: "Import 2 rows" });
    return userEvent.setup();
  }

  const question = () =>
    screen.queryByRole("combobox", { name: "Which of these is you?" });

  it("asks when no name in the file is the reader's, and waits for the answer", async () => {
    const user = await preview({});
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));

    expect(commitImportAction).not.toHaveBeenCalled();
    expect(question()).toBeInvalid();
    expect(question()).toHaveFocus();

    await user.selectOptions(question()!, "Ada Lovelace");
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));
    expect(commitImportAction).toHaveBeenCalledWith("group-1", "run-1", {
      "Ada Lovelace": "p-ada",
      Blaise: "__create__",
    });
  });

  it("takes an answer back when another is given", async () => {
    const user = await preview({});
    await user.selectOptions(question()!, "Ada Lovelace");
    await user.selectOptions(question()!, "Blaise");
    expect(screen.getByLabelText("Ada Lovelace")).toHaveValue("__create__");
    expect(screen.getByLabelText("Blaise")).toHaveValue("p-ada");
  });

  it("accepts that the reader is nobody in the file", async () => {
    const user = await preview({});
    await user.selectOptions(question()!, "None of these");
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));
    expect(commitImportAction).toHaveBeenCalledWith("group-1", "run-1", {
      "Ada Lovelace": "__create__",
      Blaise: "__create__",
    });
  });

  it("starts from the name that is probably theirs", async () => {
    await preview({ you: { id: "p-ada", likely: "Ada Lovelace" } });
    expect(question()).toHaveDisplayValue("Ada Lovelace");
    expect(screen.getByLabelText("Ada Lovelace")).toHaveValue("p-ada");
  });

  it.each([
    ["is in the file", { suggestedMapping: { "Ada Lovelace": "p-ada" } }],
    ["has no place in the group", { you: null }],
  ])("does not ask when the reader %s", async (_, over) => {
    await preview(over);
    expect(question()).not.toBeInTheDocument();
  });

  it("leads to the group once the import is done", async () => {
    const user = await preview({ you: null });
    await user.click(screen.getByRole("button", { name: "Import 2 rows" }));
    expect(
      await screen.findByRole("link", { name: "Go to the group" }),
    ).toHaveAttribute("href", "/groups/group-1");
  });
});
