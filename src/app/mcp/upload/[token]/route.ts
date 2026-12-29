import { NextResponse } from "next/server";
import { claimOnce } from "@/app/mcp/confirm";
import { openUploadToken } from "@/app/mcp/upload-token";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { trackRoute } from "@/lib/metrics/http";
import { describeError } from "@/lib/server-errors";
import { getClientIp } from "@/lib/security/actor";
import { authorizeGroup } from "@/lib/security/authorization";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { uploadRoute } from "@/lib/security/upload-route";
import { readUploadForm } from "@/lib/upload-limit";
import {
  actorOf,
  resolveLivePrincipal,
} from "@/modules/agent-access/principal";
import {
  attachReceiptToExpense,
  fileTooLarge,
  ReceiptLimitError,
  UploadRejectedError,
} from "@/modules/attachments/service";

/**
 * Where an assistant sends a receipt that did not fit in a tool call:
 * `POST /mcp/upload/<token>`, multipart, one part named `file`.
 *
 * The token is the whole of the authentication — the request carries no bearer
 * — and what it opens is one upload to one expense, once. `upload-token.ts` says
 * what that rests on. Every answer to a token that does not open is the same
 * `404`, so the address cannot be used to learn whether a group or an expense
 * exists, nor why a token was refused.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  return uploadRoute(request, () =>
    trackRoute("/mcp/upload/[token]", "POST", () => handle(request, context)),
  );
}

const NOT_FOUND = () =>
  NextResponse.json(
    { error: "This upload address is not valid, or has already been used." },
    { status: 404, headers: { "Cache-Control": "private, no-store" } },
  );

async function handle(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  if (!getEnv().agentAccessEnabled) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  const { token } = await context.params;
  const payload = openUploadToken(token);
  if (!payload) return NOT_FOUND();

  try {
    const limit = await consumeRateLimit("upload", await getClientIp());
    if (!limit.allowed) {
      return NextResponse.json(
        { error: "Too many uploads. Try again shortly." },
        {
          status: 429,
          headers: { "Retry-After": String(limit.retryAfterSeconds) },
        },
      );
    }

    const principal = await resolveLivePrincipal({
      kind: payload.k,
      credentialId: payload.c,
      userId: payload.u,
    });
    if (!principal || principal.scope !== "write") return NOT_FOUND();

    // Authorized before the address is spent, so a refusal here leaves it for
    // the next try; spent before the body is read, so two uploads racing with
    // one address cannot both be read.
    const access = await authorizeGroup(actorOf(principal), payload.g, {
      requireActive: true,
    });
    if (!(await claimOnce(payload, "mcpUpload"))) return NOT_FOUND();

    const maxBytes = getEnv().UPLOAD_MAX_BYTES;
    const formData = await readUploadForm(request, maxBytes);
    if (!formData) throw fileTooLarge(maxBytes);
    const file = formData.get("file");
    if (!(file instanceof File)) {
      return NextResponse.json(
        {
          error:
            'No file was sent. Send it as multipart form data in a field named "file".',
        },
        { status: 400 },
      );
    }

    const attachment = await attachReceiptToExpense(access, payload.e, {
      // The name the person was shown, not the one the client sent.
      name: payload.f || file.name,
      bytes: Buffer.from(await file.arrayBuffer()),
    });

    return NextResponse.json(
      {
        id: attachment.id,
        fileName: attachment.fileName,
        contentType: attachment.contentType,
        bytes: Number(attachment.byteSize),
        expenseId: payload.e,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof UploadRejectedError) {
      return NextResponse.json(
        { error: await describeError(error), code: error.code },
        { status: error.code === "fileTooLarge" ? 413 : 400 },
      );
    }
    if (error instanceof ReceiptLimitError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    if (
      error instanceof Error &&
      (error.name === "AuthorizationError" ||
        error.name === "AuthenticationRequiredError" ||
        error.name === "TokenScopeError")
    ) {
      return NOT_FOUND();
    }
    logger.error({ err: error }, "MCP receipt upload failed");
    return NextResponse.json(
      { error: "The upload could not be completed." },
      { status: 500 },
    );
  }
}
