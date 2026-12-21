import type { RestoredGroup } from "@/modules/backup/restore";

/**
 * The one request "Restore as a new group" makes, in its two forms.
 *
 * It carries the group the browser has already decrypted — exactly the JSON
 * Download would save — and the two answers from the sheet. It is built here,
 * from those three things and nothing else, so that it is plain from this
 * file alone that the recovery key cannot be in it: the key is not an
 * argument to anything here.
 */

export type CopyRefusal =
  | "not-an-export"
  | "too-new"
  | "invalid"
  | "unknown-place"
  | "invalid-name"
  | "too-large"
  | "failed";

export interface CopyPreview {
  readonly receipts: { readonly total: number; readonly available: number };
  readonly recurring: number;
  readonly recurringSkipped: number;
}

const REFUSALS: ReadonlySet<string> = new Set<CopyRefusal>([
  "not-an-export",
  "too-new",
  "invalid",
  "unknown-place",
  "invalid-name",
  "too-large",
  "failed",
]);

function body(
  group: RestoredGroup,
  answers: { you: string; name: string },
  preview: boolean,
): string {
  // The group's JSON is spliced in as it is rather than parsed and written
  // again: it is already the export, byte for byte, and a large one is
  // the size of the whole group.
  return `{"preview":${preview},"you":${JSON.stringify(answers.you)},"name":${JSON.stringify(answers.name)},"group":${group.json}}`;
}

async function post(
  payload: string,
  signal?: AbortSignal,
): Promise<
  | { ok: true; value: Record<string, unknown> }
  | { ok: false; code: CopyRefusal }
> {
  let response: Response;
  try {
    response = await fetch("/api/backup/restore", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: payload,
      cache: "no-store",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { ok: false, code: "failed" };
  }

  let answer: Record<string, unknown> = {};
  try {
    answer = (await response.json()) as Record<string, unknown>;
  } catch {
    // A proxy's error page. The status is all there is.
  }
  if (response.ok && answer.ok === true) return { ok: true, value: answer };
  if (response.status === 413) return { ok: false, code: "too-large" };
  const code = typeof answer.code === "string" ? answer.code : "failed";
  return {
    ok: false,
    code: REFUSALS.has(code) ? (code as CopyRefusal) : "failed",
  };
}

const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** What a restore would bring back. Writes nothing. */
export async function previewCopy(
  group: RestoredGroup,
  answers: { you: string; name: string },
  signal?: AbortSignal,
): Promise<
  { ok: true; preview: CopyPreview } | { ok: false; code: CopyRefusal }
> {
  const result = await post(body(group, answers, true), signal);
  if (!result.ok) return result;
  const receipts = (result.value.receipts ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    preview: {
      receipts: {
        total: count(receipts.total),
        available: count(receipts.available),
      },
      recurring: count(result.value.recurring),
      recurringSkipped: count(result.value.recurringSkipped),
    },
  };
}

/** Makes the new group, and says where it is. */
export async function restoreCopy(
  group: RestoredGroup,
  answers: { you: string; name: string },
): Promise<{ ok: true; groupId: string } | { ok: false; code: CopyRefusal }> {
  const result = await post(body(group, answers, false));
  if (!result.ok) return result;
  return typeof result.value.groupId === "string"
    ? { ok: true, groupId: result.value.groupId }
    : { ok: false, code: "failed" };
}
