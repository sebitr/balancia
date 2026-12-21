import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithIntl } from "../../../tests/helpers/intl";
import { AttachFile, type EntryAttachment } from "./attach-file";

const { upload } = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock("@/components/expenses/upload-receipt", () => ({
  uploadReceipt: upload,
}));

function renderAttach(
  overrides: Partial<Parameters<typeof AttachFile>[0]> = {},
) {
  return renderWithIntl(
    <AttachFile
      groupId="g1"
      files={[]}
      onAttached={vi.fn()}
      onRemove={vi.fn()}
      {...overrides}
    />,
  );
}

/**
 * The attach control is a row like the date and Repeats.
 *
 * It was a 22px line of text under the last card, the one control on the
 * sheet with nothing around it to hit.
 */
describe("the attach row", () => {
  it("is a full row in a card, named for what it does", () => {
    renderAttach();

    const row = screen.getByRole("button", { name: "Attach a file" });
    expect(row).toHaveClass("min-h-[52px]", "w-full");
    expect(row.closest(".shadow-hairline")).not.toBeNull();
  });

  it("opens the file picker", async () => {
    const user = userEvent.setup();
    renderAttach();

    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    const click = vi.spyOn(input as HTMLInputElement, "click");
    await user.click(screen.getByRole("button", { name: "Attach a file" }));

    expect(click).toHaveBeenCalled();
  });

  it("lists each file as a row of its own, with a remove button to hit", async () => {
    const user = userEvent.setup();
    const onRemove = vi.fn();
    renderAttach({ files: [{ id: "f1", name: "bill.pdf" }], onRemove });

    const remove = screen.getByRole("button", { name: "Remove bill.pdf" });
    expect(remove).toHaveClass("tap-target");
    await user.click(remove);

    expect(onRemove).toHaveBeenCalledWith("f1");
  });

  it("is off and says why when nothing can be attached", () => {
    renderAttach({
      files: [{ id: "f1", name: "bill.pdf" }],
      unavailable: "Files are not kept on a recurring entry.",
    });

    const row = screen.getByRole("button", { name: "Attach a file" });
    expect(row).toBeDisabled();
    expect(row).toHaveAccessibleDescription(
      "Files are not kept on a recurring entry.",
    );
    // What is already attached is still there, to come back with Repeats off.
    expect(screen.getByText("bill.pdf")).toBeInTheDocument();
  });
});

/**
 * A photo shows itself in its row, from the file that was picked.
 *
 * The picture is a `blob:` URL of the local file, so it has to be handed back
 * to the browser when its row goes and when the sheet closes.
 */
describe("a photo's row", () => {
  function Harness() {
    const [files, setFiles] = useState<readonly EntryAttachment[]>([]);
    return (
      <AttachFile
        groupId="g1"
        files={files}
        onAttached={(file) => setFiles((current) => [...current, file])}
        onRemove={(id) =>
          setFiles((current) => current.filter((file) => file.id !== id))
        }
      />
    );
  }

  const create = vi.fn((file: Blob) => `blob:${(file as File).name}`);
  const revoke = vi.fn();
  beforeEach(() => {
    create.mockClear();
    revoke.mockClear();
    // jsdom has neither; this file's environment is its own.
    Object.assign(URL, { createObjectURL: create, revokeObjectURL: revoke });
  });

  async function pick(user: ReturnType<typeof userEvent.setup>, file: File) {
    upload.mockResolvedValueOnce({
      ok: true,
      file: { id: `id-${file.name}`, fileName: file.name },
    });
    const input =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    await user.upload(input as HTMLInputElement, file);
    await screen.findByText(file.name);
  }

  it("shows the picked photo in place of the tick", async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(<Harness />);

    await pick(user, new File(["x"], "taxi.jpg", { type: "image/jpeg" }));

    const thumb = container.querySelector("img");
    expect(thumb).toHaveAttribute("src", "blob:taxi.jpg");
    expect(thumb).toHaveAttribute("loading", "lazy");
  });

  it("keeps the tick for a PDF", async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(<Harness />);

    await pick(user, new File(["x"], "bill.pdf", { type: "application/pdf" }));

    expect(container.querySelector("img")).toBeNull();
    expect(create).not.toHaveBeenCalled();
  });

  it("gives the picture back when its row is removed", async () => {
    const user = userEvent.setup();
    renderWithIntl(<Harness />);

    await pick(user, new File(["x"], "taxi.jpg", { type: "image/jpeg" }));
    await user.click(screen.getByRole("button", { name: "Remove taxi.jpg" }));

    expect(revoke).toHaveBeenCalledWith("blob:taxi.jpg");
    expect(screen.queryByText("taxi.jpg")).toBeNull();
  });

  it("gives every picture back when the sheet closes", async () => {
    const user = userEvent.setup();
    const { unmount } = renderWithIntl(<Harness />);

    await pick(user, new File(["x"], "taxi.jpg", { type: "image/jpeg" }));
    await pick(user, new File(["y"], "hotel.png", { type: "image/png" }));
    unmount();

    expect(revoke).toHaveBeenCalledWith("blob:taxi.jpg");
    expect(revoke).toHaveBeenCalledWith("blob:hotel.png");
  });

  it("falls back to the tick when the picture will not draw", async () => {
    const user = userEvent.setup();
    const { container } = renderWithIntl(<Harness />);

    await pick(user, new File(["x"], "scan.heic", { type: "image/heic" }));
    fireEvent.error(container.querySelector("img") as HTMLImageElement);

    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector(".text-positive-ink")).not.toBeNull();
  });
});
