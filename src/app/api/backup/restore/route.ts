import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { trackRoute } from "@/lib/metrics/http";
import { getCurrentUser } from "@/lib/security/actor";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { uploadRoute } from "@/lib/security/upload-route";
import { readBodyText } from "@/lib/upload-limit";
import { MAX_RESTORE_BYTES } from "@/modules/snapshots/schema";
import {
  previewGroupCopy,
  restoreGroupAsCopy,
} from "@/modules/snapshots/restore";

/**
 * One group out of an opened backup, made into a new group — or, with
 * `preview`, what that would bring back.
 *
 * The restore screen has decrypted the backup in the browser, with a key that
 * stays there. What arrives here is the one group's export, which is exactly
 * what this server is about to hold anyway, plus the two answers from the
 * confirmation sheet: which place is the person's own, and the copy's name.
 * There is no field for a key, and nothing here would know what to do with
 * one.
 *
 * A route rather than a Server Action because of size. Next caps an action's
 * body at a megabyte (`serverActions.bodySizeLimit`), which is why the import
 * stops there; a backup's group can be far larger, and this reads up to
 * `MAX_RESTORE_BYTES`, counting as it reads.
 *
 * It runs in the request rather than as a job. The person is on the sheet
 * waiting for the group, the size cap bounds the work to seconds, and a job
 * would first have to keep the decrypted group somewhere until it ran. The
 * restorer itself takes no request and returns no response, so the server's
 * own snapshots can call it from a job when they arrive.
 *
 * The session only: no API key reaches it (see `scope.ts`). `uploadRoute`
 * refuses a request another site's page makes.
 */
export async function POST(request: Request) {
  return uploadRoute(request, () =>
    trackRoute("/api/backup/restore", "POST", () => handlePost(request)),
  );
}

/** Room for the envelope around the group: the name, the place, the flag. */
const ENVELOPE_BYTES = 4096;

async function handlePost(request: Request) {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: t("authRequired") }, { status: 401 });
  }

  const limit = await consumeRateLimit("groupRestore", user.userId);
  if (!limit.allowed) {
    return NextResponse.json(
      { error: t("rateLimited") },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      },
    );
  }

  const text = await readBodyText(request, MAX_RESTORE_BYTES + ENVELOPE_BYTES);
  if (text === null) {
    return NextResponse.json({ ok: false, code: "too-large" }, { status: 413 });
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json(
      { ok: false, code: "not-an-export" },
      { status: 400 },
    );
  }
  const envelope =
    typeof body === "object" && body !== null
      ? (body as Record<string, unknown>)
      : {};
  const you = typeof envelope.you === "string" ? envelope.you : "";
  const name = typeof envelope.name === "string" ? envelope.name : undefined;
  const options = { restorerParticipantId: you, name };

  const result =
    envelope.preview === true
      ? await previewGroupCopy(user, envelope.group, options)
      : await restoreGroupAsCopy(user, envelope.group, options);

  if (result.ok) {
    return NextResponse.json(result, {
      status: envelope.preview === true ? 200 : 201,
      headers: { "Cache-Control": "no-store" },
    });
  }
  // The code, for the screen to word in the reader's language. What exactly
  // was wrong with a file stays out of the answer and out of the log: it is
  // somebody's money, described.
  return NextResponse.json(
    { ok: false, code: result.code },
    { status: result.code === "failed" ? 500 : 422 },
  );
}
