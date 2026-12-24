import "server-only";
import { and, eq, isNotNull } from "drizzle-orm";
import type { Database } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { Deliver } from "./deliver";
import {
  renderSecurityNoticeEmail,
  type SecurityEvent,
} from "./emails/templates";
import { sendMail } from "./mailer";

/** Where the owner puts it right, if it was not them. See the template. */
const REMEDY: Record<SecurityEvent, string> = {
  passwordSet: "/forgot-password",
  passkeyAdded: "/settings/security",
};

export interface SecurityNoticeOptions {
  /** The language the person was reading in, for an account with none stored. */
  readonly locale?: string | null;
  /** The request paths pass `afterResponse`; left out, the mail is awaited. */
  readonly deliver?: Deliver;
}

/**
 * Tells an account's owner that a way into it has changed.
 *
 * Called once the change is stored, and it never throws. The change has
 * already happened, so a mail server that is down must not report it as
 * failed — somebody told their password was not changed would go on typing the
 * old one. The opposite of `requestEmailChange`, whose notice goes first
 * because there the change can still be stopped.
 *
 * Only to an address somebody has proved they read. A signup takes an address
 * on trust, so without that rule a stranger could register yours and have a
 * mail sent to you for every passkey they added.
 */
export async function sendSecurityNotice(
  userId: string,
  event: SecurityEvent,
  options: SecurityNoticeOptions & { db: Database },
): Promise<void> {
  const env = getEnv();
  if (!env.smtpEnabled) return;

  const send = async () => {
    try {
      const [owner] = await options.db
        .select({ email: users.email, locale: users.locale })
        .from(users)
        .where(and(eq(users.id, userId), isNotNull(users.emailVerifiedAt)))
        .limit(1);
      if (!owner) return;

      await sendMail({
        to: owner.email,
        ...renderSecurityNoticeEmail({
          locale: owner.locale ?? options.locale,
          origin: env.appOrigin,
          event,
          url: `${env.appOrigin}${REMEDY[event]}`,
        }),
      });
    } catch (error) {
      logger.error(
        { err: error, userId, event },
        "Could not tell an account's owner that a way into it changed",
      );
    }
  };

  const deliver: Deliver = options.deliver ?? ((work) => work());
  await deliver(send);
}
