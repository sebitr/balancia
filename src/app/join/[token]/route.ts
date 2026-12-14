import { NextResponse } from "next/server";
import { getClientIp } from "@/lib/security/actor";
import { consumeRateLimit } from "@/lib/security/rate-limit";
import {
  describeInvitation,
  InvalidInvitationError,
  redeemInvitation,
} from "@/lib/security/guest-session";
import { keepGuestSession } from "@/modules/guests/device";
import { isLinkPreviewCrawler } from "@/lib/link-preview";
import { joinLinkPreviewResponse } from "@/modules/join/preview";
import { getDb } from "@/lib/db/client";
import { recordActivity } from "@/modules/activity/service";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";

/**
 * Guest invitation redemption.
 *
 * The token appears in the URL exactly once, for the length of this request:
 *
 *   1. Rate limit by client IP, so a link cannot be brute-forced.
 *   2. Exchange the invitation token for a guest session token.
 *   3. Set the session as an HttpOnly cookie.
 *   4. Redirect (303) to the invite screen, which contains no token.
 *
 * A chat app drawing a preview of the link takes none of those steps: it is
 * recognised first and answered with a document, below.
 *
 * After the redirect the invitation token is not in the address bar, not in
 * history, and not in any referrer sent to a third party. It is never logged:
 * the handler logs the invitation's *id*, resolved after redemption.
 */
export async function GET(
  request: Request,
  context: RouteContext<"/join/[token]">,
) {
  const { token } = await context.params;
  const env = getEnv();

  /*
   * A chat app drawing the bubble. Everything the group-wide link says about
   * this is true here and more so: redeeming writes a guest session and puts
   * a join in the group's history, so a crawler following the redirect used
   * to announce a stranger's arrival every time the link was pasted anywhere.
   * `describeInvitation` reads what the bubble needs and spends nothing.
   */
  if (isLinkPreviewCrawler(request.headers.get("user-agent"))) {
    const budget = await consumeRateLimit("guestRedeem", await getClientIp());
    const preview = budget.allowed
      ? await describeInvitation(token).catch(() => null)
      : null;
    return joinLinkPreviewResponse(
      `/join/${token}`,
      preview
        ? {
            kind: "personal",
            groupName: preview.groupName,
            groupIcon: preview.groupIcon,
            groupIconColor: preview.groupIconColor,
          }
        : { kind: "dead" },
    );
  }

  const limit = await consumeRateLimit("guestRedeem", await getClientIp());
  if (!limit.allowed) {
    return NextResponse.redirect(
      new URL("/join/error?reason=rate-limited", env.appOrigin),
      { status: 303 },
    );
  }

  try {
    const redeemed = await redeemInvitation(token);

    // Record the join inside the group's history. The token is not part of it.
    await recordActivity(getDb(), {
      groupId: redeemed.context.groupId,
      action: "guest_link.redeemed",
      entityType: "guest_invitation",
      entityId: redeemed.context.invitationId,
      actorType: "guest",
      actorParticipantId: redeemed.context.participantId,
      actorLabel: redeemed.context.displayName,
    });

    // Beside whatever other groups this browser already holds as a guest,
    // rather than in place of them: a second link is a second group, and
    // opening it must not cost the guest the first.
    await keepGuestSession(redeemed);

    logger.info(
      {
        groupId: redeemed.context.groupId,
        invitationId: redeemed.context.invitationId,
      },
      "Guest invitation redeemed",
    );

    // 303 so the browser issues a fresh GET to a token-free URL. That URL is
    // the invite screen rather than the group: it is the first thing the guest
    // sees, and it reads the session from the cookie, so the token stops here.
    return NextResponse.redirect(new URL("/invite", env.appOrigin), {
      status: 303,
    });
  } catch (error) {
    if (error instanceof InvalidInvitationError) {
      return NextResponse.redirect(
        new URL(`/join/error?reason=${error.reason}`, env.appOrigin),
        { status: 303 },
      );
    }
    logger.error({ err: error }, "Guest invitation redemption failed");
    return NextResponse.redirect(
      new URL("/join/error?reason=unavailable", env.appOrigin),
      { status: 303 },
    );
  }
}
