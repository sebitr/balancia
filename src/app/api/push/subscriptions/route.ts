import { NextResponse } from "next/server";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { getClientIp, getCurrentUser } from "@/lib/security/actor";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import { logger } from "@/lib/logger";
import { isPushConfigured } from "@/lib/push/send";
import { trackRoute } from "@/lib/metrics/http";
import {
  deleteSubscription,
  endpointHasNoNul,
  InvalidSubscriptionError,
  saveSubscription,
  subscriptionInputSchema,
} from "@/modules/notifications/subscriptions";

/**
 * Registering and forgetting a device for push.
 *
 * Signed-in users only. A guest is a link holder with no account: there is
 * nothing to attach a device to, and nothing to stop the next link holder from
 * inheriting the previous one's notifications.
 */

const postSchema = z.object({
  subscription: subscriptionInputSchema,
  /**
   * The endpoint this one replaces, when the browser rotated it. Removed as
   * well as the new one being stored, so a rotation does not leave a dead row
   * behind that the worker keeps trying.
   */
  previousEndpoint: z.string().max(2048).refine(endpointHasNoNul).nullish(),
});

const deleteSchema = z.object({
  endpoint: z.string().min(1).max(2048).refine(endpointHasNoNul),
});

export async function POST(request: Request) {
  return trackRoute("/api/push/subscriptions", "POST", () =>
    handlePost(request),
  );
}

async function handlePost(request: Request) {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: t("authRequired") }, { status: 401 });
  }

  if (!isPushConfigured()) {
    return NextResponse.json(
      { error: t("pushNotConfigured") },
      { status: 503 },
    );
  }

  const limit = await consumeRateLimit("pushSubscribe", await getClientIp());
  if (!limit.allowed) {
    return NextResponse.json(
      { error: t("pushRateLimited") },
      {
        status: 429,
        headers: { "Retry-After": String(limit.retryAfterSeconds) },
      },
    );
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: t("malformedRequest") }, { status: 400 });
  }

  // The schema's own issues are Zod's English and are about a payload the
  // browser composed, not anything the reader typed: one sentence they can act
  // on is the whole of what this is worth saying.
  const parsed = postSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: t("malformedRequest") }, { status: 400 });
  }

  try {
    if (parsed.data.previousEndpoint) {
      await deleteSubscription(user.userId, parsed.data.previousEndpoint);
    }
    await saveSubscription(user.userId, parsed.data.subscription, {
      userAgent: (await headers()).get("user-agent"),
    });
  } catch (error) {
    if (error instanceof InvalidSubscriptionError) {
      return NextResponse.json(
        { error: t("deviceNotRegistered") },
        { status: 400 },
      );
    }
    // Never log the endpoint: it is a capability to send to someone's device.
    logger.error({ err: error }, "Could not store a push subscription");
    return NextResponse.json(
      { error: t("deviceNotRegistered") },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true }, { status: 201 });
}

export async function DELETE(request: Request) {
  return trackRoute("/api/push/subscriptions", "DELETE", () =>
    handleDelete(request),
  );
}

async function handleDelete(request: Request) {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: t("authRequired") }, { status: 401 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: t("malformedRequest") }, { status: 400 });
  }

  const parsed = deleteSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: t("malformedRequest") }, { status: 400 });
  }

  // Scoped to the caller inside the query, so knowing an endpoint is not
  // enough to unsubscribe somebody else.
  const removed = await deleteSubscription(user.userId, parsed.data.endpoint);
  return NextResponse.json({ ok: true, removed });
}
