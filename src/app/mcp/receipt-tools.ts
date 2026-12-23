import "server-only";
import { createHash } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { getEnv } from "@/lib/env";
import type { Principal } from "@/modules/agent-access/principal";
import {
  attachReceiptToExpense,
  listAttachmentsForExpense,
  ReceiptLimitError,
  removeExpenseReceipt,
  UploadRejectedError,
} from "@/modules/attachments/service";
import { EditConflictError } from "@/modules/expenses/edit-conflict";
import { getExpense } from "@/modules/expenses/service";
import { QUOTED_TEXT_NOTE, quoted } from "./confirm";
import { ATTACH_RECEIPT_OUTPUT, REMOVE_RECEIPT_OUTPUT } from "./outputs";
import { resolveGroup } from "./resolve";
import {
  amountText,
  groupRef,
  runWriteTool,
  shown,
  ToolFailure,
} from "./support";
import {
  mintUploadToken,
  UPLOAD_URL_TTL_SECONDS,
  uploadUrl,
} from "./upload-token";
import { lines } from "./write-tools";

/**
 * Receipts: the files behind an expense.
 *
 * Two tools, both thin shapes around services that already exist
 * (`attachReceiptToExpense`, `removeExpenseReceipt`), so the rules a file
 * meets are the ones every receipt meets — what it is is decided from its bytes
 * and never from its name or what the client calls it, only JPEG, PNG, WebP,
 * GIF, HEIC and PDF are kept, the size and the group's room are limited, and an
 * expense holds ten.
 *
 * How a file gets here is the part with no precedent. A model has to write out
 * every byte it sends, and a tool call's body is capped, so there are two ways:
 *
 *  - **In the call**, as base64, for a file small enough to be written out —
 *    a photo the assistant has shrunk, a one-page slip. `INLINE_MAX_BYTES`.
 *  - **At an address**, for the rest. The tool asks the person, then returns a
 *    single-use address for this expense (`upload-token.ts`) and the assistant
 *    sends the file there from wherever it holds it. Nothing is changed until
 *    it arrives. This needs an assistant that can reach this server from a
 *    shell — Claude Code and the desktop apps can, a chat that only calls tools
 *    cannot — which is why the inline form exists.
 *
 * The person is asked before either, as for every change (`confirm.ts`): for
 * the address form that is the moment the address is handed out, and the
 * question names the file the address is for.
 */

/** The most a file may be to travel inside a call: base64 stays under 200 KB. */
export const INLINE_MAX_BYTES = 150_000;

const GROUP = z
  .string()
  .min(1)
  .max(200)
  .describe(
    'The group: its name (e.g. "Lisbon trip") or its id from balancia_list_groups.',
  );

const EXPENSE_ID = z
  .uuid()
  .describe("The expense's id, from balancia_list_transactions.");

export function registerReceiptTools(server: McpServer, principal: Principal) {
  server.registerTool(
    "balancia_attach_receipt",
    {
      title: "Attach a receipt to an expense",
      description: `Attaches a file — a receipt or an invoice, as a JPEG, PNG, WebP, GIF, HEIC or PDF — to an existing expense. Two ways to send the file. If it is small (up to ${Math.floor(INLINE_MAX_BYTES / 1000)} KB, e.g. a photo you have shrunk), pass it as base64 in \`content\`; it is attached at once. Otherwise leave \`content\` out: the person is asked, and you get a single-use upload address, valid ${UPLOAD_URL_TTL_SECONDS / 60} minutes, to send the file to with the \`curl\` command in the answer — which needs a shell that can reach this server. The expense is not changed until the file arrives, so check it with balancia_get_expense afterwards. The type is decided from the file's bytes, not its name. An expense holds ten receipts. Attaching the same file twice attaches it twice. Remove one with balancia_remove_receipt.`,
      inputSchema: z.object({
        group: GROUP,
        expenseId: EXPENSE_ID,
        fileName: z
          .string()
          .trim()
          .min(1)
          .max(200)
          .describe(
            'The file\'s name, e.g. "hornbach-2026-12-04.pdf". Shown to the group beside the expense.',
          ),
        content: z
          .string()
          .max(Math.ceil((INLINE_MAX_BYTES * 4) / 3) + 100)
          .optional()
          .describe(
            "The file itself, base64-encoded, when it is small enough. Omit it to get an upload address instead.",
          ),
      }),
      outputSchema: ATTACH_RECEIPT_OUTPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input, ctx) =>
      runWriteTool(
        "balancia_attach_receipt",
        principal,
        ctx,
        async (actor, confirm) => {
          const access = await resolveGroup(actor, input.group, {
            requireActive: true,
          });
          const expense = await getExpense(access.groupId, input.expenseId);
          if (!expense) {
            throw new ToolFailure(
              "No such expense in this group. It may have been deleted.",
            );
          }

          const bytes =
            input.content === undefined ? null : decodeContent(input.content);
          // What the person agrees to is this file, so the question's digest
          // includes it: a different file in a second call is asked about again.
          const fileDigest =
            bytes === null
              ? null
              : createHash("sha256").update(bytes).digest("base64url");

          await confirm({
            change: {
              groupId: access.groupId,
              expenseId: expense.id,
              fileName: input.fileName,
              fileDigest,
            },
            message: () =>
              lines(
                `Attach a receipt to this expense in ${quoted(access.group.name)}?`,
                `${quoted(expense.description)}: ${amountText(expense.amount, expense.currency)} on ${expense.expenseDate}`,
                bytes === null
                  ? `File: ${quoted(input.fileName)}, sent next from the assistant's side`
                  : `File: ${quoted(input.fileName)} (${Math.max(1, Math.round(bytes.byteLength / 1000))} KB)`,
                QUOTED_TEXT_NOTE,
              ),
          });

          if (bytes === null) {
            const { token } = mintUploadToken(principal, {
              groupId: access.groupId,
              expenseId: expense.id,
              fileName: input.fileName,
            });
            const url = uploadUrl(token);
            return {
              group: groupRef(access),
              expenseId: expense.id,
              attached: null,
              upload: {
                url,
                method: "POST" as const,
                field: "file" as const,
                expiresInMinutes: UPLOAD_URL_TTL_SECONDS / 60,
                maxBytes: getEnv().UPLOAD_MAX_BYTES,
                curl: `curl -sS -F "file=@/path/to/${shownFileName(input.fileName)}" "${url}"`,
              },
              undo: "balancia_remove_receipt, once the file has arrived",
            };
          }

          const attached = await attach(
            access,
            expense.id,
            input.fileName,
            bytes,
          );
          return {
            group: groupRef(access),
            expenseId: expense.id,
            attached: {
              id: attached.id,
              fileName: shown(attached.fileName),
              type: attached.contentType,
              bytes: Number(attached.byteSize),
            },
            upload: null,
            undo: `balancia_remove_receipt with receiptId ${attached.id}`,
          };
        },
      ),
  );

  server.registerTool(
    "balancia_remove_receipt",
    {
      title: "Remove a receipt from an expense",
      description:
        "Takes one receipt off an expense. Unlike deleting an expense this cannot be undone: the file is deleted. Get the receipt's id from balancia_get_expense (receiptFiles), and confirm with the person which file they mean.",
      inputSchema: z.object({
        group: GROUP,
        expenseId: EXPENSE_ID,
        receiptId: z.uuid().describe("The receipt's id, from receiptFiles."),
      }),
      outputSchema: REMOVE_RECEIPT_OUTPUT,
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    ({ group, expenseId, receiptId }, ctx) =>
      runWriteTool(
        "balancia_remove_receipt",
        principal,
        ctx,
        async (actor, confirm) => {
          const access = await resolveGroup(actor, group, {
            requireActive: true,
          });
          const [expense, files] = await Promise.all([
            getExpense(access.groupId, expenseId),
            listAttachmentsForExpense(access.groupId, expenseId),
          ]);
          const file = files.find((candidate) => candidate.id === receiptId);
          if (!expense || !file) {
            throw new ToolFailure(
              "No such receipt on that expense. It may already have been removed; check balancia_get_expense.",
            );
          }

          // The question describes the expense as well as the file, and the
          // file is deleted for good: the yes is for this version of it.
          const subject = { groupId: access.groupId, expenseId, receiptId };
          const changed =
            "That expense changed since it was shown for confirmation. Nothing was removed. Call the tool again, so that the person is shown it as it is now and confirms it.";
          await confirm({
            change: { ...subject, version: expense.version },
            entry: { subject, changed },
            message: () =>
              lines(
                `Remove a receipt from this expense in ${quoted(access.group.name)}? The file is deleted and cannot be put back.`,
                `${quoted(expense.description)}: ${amountText(expense.amount, expense.currency)} on ${expense.expenseDate}`,
                `File: ${quoted(file.fileName)}`,
                QUOTED_TEXT_NOTE,
              ),
          });

          try {
            await removeExpenseReceipt(access, expenseId, receiptId, {
              expectedVersion: expense.version,
            });
          } catch (error) {
            if (error instanceof EditConflictError) {
              throw new ToolFailure(changed);
            }
            throw refusal(error) ?? error;
          }
          return {
            group: groupRef(access),
            expenseId,
            removed: { id: receiptId },
          };
        },
      ),
  );
}

/** A base64 string as bytes, or the sentence that says what was wrong. */
function decodeContent(content: string): Buffer {
  // A client may send a data URL; the bytes are after the comma.
  const encoded = content.replace(/^data:[^,]*,/, "").replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/_-]*={0,2}$/.test(encoded)) {
    throw new ToolFailure(
      "`content` is not valid base64. Nothing was attached. Send the file's bytes base64-encoded, or leave `content` out to get an upload address.",
    );
  }
  const bytes = Buffer.from(encoded, "base64");
  if (bytes.byteLength === 0) {
    throw new ToolFailure("`content` is empty. Nothing was attached.");
  }
  if (bytes.byteLength > INLINE_MAX_BYTES) {
    throw new ToolFailure(
      `That file is ${Math.round(bytes.byteLength / 1000)} KB, more than the ${Math.floor(INLINE_MAX_BYTES / 1000)} KB a call can carry. Nothing was attached. Leave \`content\` out to get an upload address for it.`,
    );
  }
  return bytes;
}

async function attach(
  access: Parameters<typeof attachReceiptToExpense>[0],
  expenseId: string,
  fileName: string,
  bytes: Buffer,
) {
  try {
    return await attachReceiptToExpense(access, expenseId, {
      name: fileName,
      bytes,
    });
  } catch (error) {
    throw refusal(error) ?? error;
  }
}

/** The refusals a file can earn, in the vocabulary of a tool. */
function refusal(error: unknown): ToolFailure | null {
  if (
    error instanceof UploadRejectedError ||
    error instanceof ReceiptLimitError
  ) {
    return new ToolFailure(`${error.message} Nothing was attached.`);
  }
  return null;
}

/** The name as it goes in the command: the part a shell has no quarrel with. */
function shownFileName(fileName: string): string {
  return fileName.replace(/[^A-Za-z0-9._-]/g, "_");
}
