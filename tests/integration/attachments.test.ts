import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { attachments } from "@/lib/db/schema";
import {
  LocalStorageDriver,
  setStorageDriver,
  StorageError,
} from "@/lib/storage";
import { AuthorizationError } from "@/lib/security/authorization";
import { activityEvents } from "@/lib/db/schema";
import { authorizeGroup } from "@/lib/security/authorization";
import { createExpense, updateExpense } from "@/modules/expenses/service";
import {
  MAX_RECEIPTS_PER_EXPENSE,
  ReceiptLimitError,
  UploadRejectedError,
  attachReceiptToExpense,
  removeExpenseReceipt,
  deleteAttachment,
  downloadAttachment,
  sweepOrphanedAttachments,
  uploadAttachment,
} from "@/modules/attachments/service";
import {
  createTestGroup,
  createTestUser,
  isoToday,
} from "../helpers/factories";

/**
 * Receipt storage: content sniffing, authorization on download, and the
 * property that a receipt from one group is unreachable from another.
 */

// Minimal valid files, byte-for-byte, so file-type can identify them.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000100" +
    "05fe02fea7d4e2110000000049454e44ae426082",
  "hex",
);
const JPEG = Buffer.concat([
  Buffer.from("ffd8ffe000104a46494600010100000100010000", "hex"),
  Buffer.alloc(64, 0x20),
  Buffer.from("ffd9", "hex"),
]);
const PDF = Buffer.concat([
  Buffer.from("%PDF-1.7\n", "utf8"),
  Buffer.alloc(64, 0x20),
  Buffer.from("\n%%EOF\n", "utf8"),
]);

let storageRoot: string;

beforeAll(async () => {
  storageRoot = await mkdtemp(path.join(tmpdir(), "balancia-storage-"));
  setStorageDriver(new LocalStorageDriver(storageRoot));
});

afterAll(async () => {
  setStorageDriver(undefined);
  await rm(storageRoot, { recursive: true, force: true });
});

describe("uploads", () => {
  it("accepts a PNG and stores it under a random key", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const uploaded = await uploadAttachment(group.access, {
      name: "receipt.png",
      bytes: PNG,
    });

    expect(uploaded.contentType).toBe("image/png");
    expect(uploaded.fileName).toBe("receipt.png");

    const db = getDb();
    const [row] = await db
      .select()
      .from(attachments)
      .where(eq(attachments.id, uploaded.id));

    // The stored key must not contain anything the client supplied.
    expect(row.storageKey).toMatch(/^receipts\/[0-9a-f-]+\/[0-9a-f]{48}$/);
    expect(row.storageKey).not.toContain("receipt.png");
    expect(row.checksum).toHaveLength(64);
  });

  it("accepts JPEG and PDF", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const jpeg = await uploadAttachment(group.access, {
      name: "a.jpg",
      bytes: JPEG,
    });
    expect(jpeg.contentType).toBe("image/jpeg");

    const pdf = await uploadAttachment(group.access, {
      name: "a.pdf",
      bytes: PDF,
    });
    expect(pdf.contentType).toBe("application/pdf");
  });

  it("rejects a file whose content is not an allowed type, whatever it is named", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    // An HTML document dressed up as a JPEG.
    await expect(
      uploadAttachment(group.access, {
        name: "receipt.jpg",
        bytes: Buffer.from("<html><script>alert(1)</script></html>", "utf8"),
      }),
    ).rejects.toThrow(UploadRejectedError);

    // SVG is refused on purpose: it is a script-capable document.
    await expect(
      uploadAttachment(group.access, {
        name: "receipt.svg",
        bytes: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
          "utf8",
        ),
      }),
    ).rejects.toThrow(UploadRejectedError);
  });

  it("rejects an empty file", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    await expect(
      uploadAttachment(group.access, { name: "x.png", bytes: Buffer.alloc(0) }),
    ).rejects.toThrow(UploadRejectedError);
  });

  it("strips path components and control characters from the stored name", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);

    const uploaded = await uploadAttachment(group.access, {
      name: "../../etc/passwd\u0000.png",
      bytes: PNG,
    });

    expect(uploaded.fileName).toBe("passwd.png");
    expect(uploaded.fileName).not.toContain("..");
    expect(uploaded.fileName).not.toContain("/");
  });
});

describe("downloads", () => {
  it("returns the stored bytes to a member of the group", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const uploaded = await uploadAttachment(group.access, {
      name: "receipt.png",
      bytes: PNG,
    });

    const download = await downloadAttachment(group.access, uploaded.id);
    expect(download.contentType).toBe("image/png");
    expect(Buffer.compare(download.bytes, PNG)).toBe(0);
  });

  it("refuses an attachment belonging to another group", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor, { name: "Owner" });
    const otherGroup = await createTestGroup(actor, { name: "Other" });

    const uploaded = await uploadAttachment(group.access, {
      name: "private.png",
      bytes: PNG,
    });

    // Same user, different group context: the ID must not resolve.
    await expect(
      downloadAttachment(otherGroup.access, uploaded.id),
    ).rejects.toThrow(AuthorizationError);
  });

  it("refuses a deleted attachment", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const uploaded = await uploadAttachment(group.access, {
      name: "gone.png",
      bytes: PNG,
    });

    await deleteAttachment(group.access, uploaded.id);

    await expect(downloadAttachment(group.access, uploaded.id)).rejects.toThrow(
      AuthorizationError,
    );
  });
});

describe("storage driver safety", () => {
  it("refuses keys that would escape the storage root", async () => {
    const driver = new LocalStorageDriver(storageRoot);
    await expect(driver.get("../../../etc/passwd")).rejects.toThrow(
      StorageError,
    );
    await expect(driver.get("receipts/../../escape")).rejects.toThrow(
      StorageError,
    );
  });
});

describe("orphan cleanup", () => {
  it("removes uploads that were never attached to an expense", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const uploaded = await uploadAttachment(group.access, {
      name: "orphan.png",
      bytes: PNG,
    });

    // Backdate it past the grace period.
    const db = getDb();
    await db
      .update(attachments)
      .set({ createdAt: new Date(Date.now() - 48 * 60 * 60 * 1000) })
      .where(eq(attachments.id, uploaded.id));

    const removed = await sweepOrphanedAttachments(
      new Date(Date.now() - 24 * 60 * 60 * 1000),
    );
    expect(removed).toBeGreaterThan(0);

    const rows = await db
      .select()
      .from(attachments)
      .where(eq(attachments.id, uploaded.id));
    expect(rows).toHaveLength(0);
  });
});

describe("receipts put on an expense that exists (the assistant's way in)", () => {
  async function expenseIn(group: Awaited<ReturnType<typeof createTestGroup>>) {
    return createExpense(group.access, {
      description: "Hornbach",
      notes: "",
      category: "",
      amount: "23900",
      currency: "CHF",
      exchangeRate: "",
      expenseDate: isoToday(),
      payers: [{ participantId: group.ownerParticipantId, amount: "23900" }],
      splitMethod: "equal" as const,
      splitEntries: [{ participantId: group.ownerParticipantId }],
    });
  }

  it("stores the file and links it to the expense in one step", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const expenseId = await expenseIn(group);

    const attached = await attachReceiptToExpense(group.access, expenseId, {
      name: "hornbach.pdf",
      bytes: PDF,
    });

    const [row] = await getDb()
      .select()
      .from(attachments)
      .where(eq(attachments.id, attached.id));
    expect(row.expenseId).toBe(expenseId);
    expect(row.contentType).toBe("application/pdf");
    expect(row.deletedAt).toBeNull();
  });

  it("applies the same rules as any upload: the bytes decide what it is", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const expenseId = await expenseIn(group);

    await expect(
      attachReceiptToExpense(group.access, expenseId, {
        name: "receipt.pdf",
        bytes: Buffer.from("<html><script>alert(1)</script></html>"),
      }),
    ).rejects.toThrow(UploadRejectedError);

    const rows = await getDb()
      .select()
      .from(attachments)
      .where(eq(attachments.groupId, group.groupId));
    expect(rows).toHaveLength(0);
  });

  it("stores nothing for an expense that is not in the group", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const other = await createTestGroup(await createTestUser());
    const foreign = await expenseIn(other);

    await expect(
      attachReceiptToExpense(group.access, foreign, {
        name: "a.pdf",
        bytes: PDF,
      }),
    ).rejects.toThrow(AuthorizationError);

    const rows = await getDb()
      .select()
      .from(attachments)
      .where(eq(attachments.groupId, group.groupId));
    expect(rows).toHaveLength(0);
  });

  it("holds an expense to ten receipts, and leaves no stray file past that", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const expenseId = await expenseIn(group);

    for (let i = 0; i < MAX_RECEIPTS_PER_EXPENSE; i += 1) {
      await attachReceiptToExpense(group.access, expenseId, {
        name: `r${i}.pdf`,
        bytes: PDF,
      });
    }
    await expect(
      attachReceiptToExpense(group.access, expenseId, {
        name: "eleventh.pdf",
        bytes: PDF,
      }),
    ).rejects.toThrow(ReceiptLimitError);

    const rows = await getDb()
      .select()
      .from(attachments)
      .where(eq(attachments.groupId, group.groupId));
    expect(rows).toHaveLength(MAX_RECEIPTS_PER_EXPENSE);
  });

  it("removes a receipt from its own expense only", async () => {
    const actor = await createTestUser();
    const group = await createTestGroup(actor);
    const first = await expenseIn(group);
    const second = await expenseIn(group);
    const attached = await attachReceiptToExpense(group.access, first, {
      name: "a.pdf",
      bytes: PDF,
    });

    // Named with the wrong expense: not found, and still there.
    await expect(
      removeExpenseReceipt(group.access, second, attached.id),
    ).rejects.toThrow(AuthorizationError);
    await expect(
      downloadAttachment(group.access, attached.id),
    ).resolves.toBeTruthy();

    await removeExpenseReceipt(group.access, first, attached.id);
    await expect(downloadAttachment(group.access, attached.id)).rejects.toThrow(
      AuthorizationError,
    );
  });

  describe("in the group's history", () => {
    const eventsOf = (groupId: string) =>
      getDb()
        .select()
        .from(activityEvents)
        .where(eq(activityEvents.groupId, groupId))
        .orderBy(activityEvents.createdAt);

    /** The same person, as an assistant acts for them. */
    async function asAssistant(
      actor: Awaited<ReturnType<typeof createTestUser>>,
      groupId: string,
    ) {
      return authorizeGroup(
        { ...actor, viaApiToken: true, viaAssistant: true },
        groupId,
      );
    }

    it("says the receipts moved when an assistant attaches one, and that it was an assistant", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const expenseId = await expenseIn(group);
      const access = await asAssistant(actor, group.groupId);

      await attachReceiptToExpense(access, expenseId, {
        name: "hornbach-private-name.pdf",
        bytes: PDF,
      });

      const [, attached] = await eventsOf(group.groupId);
      expect(attached).toMatchObject({
        action: "expense.updated",
        entityId: expenseId,
        viaAssistant: true,
        metadata: {
          description: "Hornbach",
          amount: "23900",
          currency: "CHF",
          changed: ["receipts"],
        },
      });
      // Never the file's name: it is often a merchant and a date.
      expect(JSON.stringify(attached!.metadata)).not.toContain(
        "hornbach-private",
      );
    });

    it("writes nothing for a file that was refused", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const expenseId = await expenseIn(group);

      await expect(
        attachReceiptToExpense(group.access, expenseId, {
          name: "x.pdf",
          bytes: Buffer.from("not a receipt"),
        }),
      ).rejects.toThrow(UploadRejectedError);

      expect(await eventsOf(group.groupId)).toHaveLength(1); // the expense itself
    });

    it("says the receipts moved when one is removed, as an assistant too", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const expenseId = await expenseIn(group);
      const access = await asAssistant(actor, group.groupId);
      const attached = await attachReceiptToExpense(access, expenseId, {
        name: "a.pdf",
        bytes: PDF,
      });

      await removeExpenseReceipt(access, expenseId, attached.id);

      const events = await eventsOf(group.groupId);
      expect(events).toHaveLength(3);
      expect(events[2]).toMatchObject({
        action: "expense.updated",
        viaAssistant: true,
        metadata: { changed: ["receipts"] },
      });
    });

    it("says the receipts moved when the entry form saves a new one, and only then", async () => {
      const actor = await createTestUser();
      const group = await createTestGroup(actor);
      const expenseId = await expenseIn(group);
      const upload = await uploadAttachment(group.access, {
        name: "a.png",
        bytes: PNG,
      });
      const input = {
        description: "Hornbach",
        notes: "",
        category: "",
        amount: "23900",
        currency: "CHF",
        exchangeRate: "",
        expenseDate: isoToday(),
        payers: [{ participantId: group.ownerParticipantId, amount: "23900" }],
        splitMethod: "equal" as const,
        splitEntries: [{ participantId: group.ownerParticipantId }],
        attachmentIds: [upload.id],
      };

      await updateExpense(group.access, expenseId, input);
      // Saved again with the receipt it already holds: nothing new on it.
      await updateExpense(group.access, expenseId, input);

      const [, first, second] = await eventsOf(group.groupId);
      expect(first!.metadata).toMatchObject({ changed: ["receipts"] });
      expect(second!.metadata).toMatchObject({ changed: [] });
    });
  });
});
