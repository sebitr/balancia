import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/security/actor";
import { trackRoute } from "@/lib/metrics/http";
import {
  endpointHasNoNul,
  hasSubscription,
} from "@/modules/notifications/subscriptions";

/**
 * Whether this account still has the asking browser's subscription.
 *
 * The browser holds one half of a subscription and the server the other, and
 * taking an account back forgets the server's half of every device. Without
 * this the switch, which reads the browser, went on saying "on".
 *
 * A POST that changes nothing, because the endpoint is a capability to send to
 * that device and does not belong in an address or a log. Somebody else's
 * endpoint gets the answer an unknown one does.
 */

const bodySchema = z.object({
  endpoint: z.string().min(1).max(2048).refine(endpointHasNoNul),
});

export async function POST(request: Request) {
  return trackRoute("/api/push/subscriptions/known", "POST", () =>
    handlePost(request),
  );
}

async function handlePost(request: Request) {
  const t = await getTranslations("serverErrors");

  const user = await getCurrentUser();
  if (!user) {
    return NextResponse.json({ error: t("authRequired") }, { status: 401 });
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: t("malformedRequest") }, { status: 400 });
  }

  return NextResponse.json({
    known: await hasSubscription(user.userId, parsed.data.endpoint),
  });
}
