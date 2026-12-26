import {
  renderEmailChangeEmail,
  renderEmailChangeNoticeEmail,
  renderPasswordResetEmail,
  renderSecurityNoticeEmail,
  renderSignInCodeEmail,
  renderVerifyCodeEmail,
  renderVerifyEmail,
  renderWaitingEmail,
  type RenderedEmail,
} from "./templates";
import { waitingLine } from "@/modules/notifications/waiting-line";
import type { NotificationEntry } from "@/modules/notifications/types";
import { resolveLocale } from "@/i18n/emails";

/**
 * One set of every email, from one set of sample values.
 *
 * Shared by `scripts/render-emails.ts`, which writes it to disk, and by the
 * template tests, which assert what it writes — so the fixtures and the
 * assertions cannot drift by being generated from different inputs.
 *
 * The tokens and the address are the ones the design handoff used. Keeping
 * them is what lets the rendered English files be diffed against those
 * references directly; see tests/fixtures/emails/README.md.
 *
 * The two code emails have no handoff to be diffed against. They are rendered
 * anyway, because they are emails, and an email nothing renders is an email
 * whose markup changes unreviewed.
 */

const ORIGIN = "https://balancia.app";

export const SAMPLE = {
  verifyToken: "OQAWX41O13F2eGwQR9_FP6KpFdng9IvEYhXTsAOIoIE",
  resetToken: "AwA5-bcRwgnFpuqKIoFWklggr0jcCEh67gt7M1Qku1Y",
  changeToken: "rXk7XUERrBUbxb0TFTynNgtu1BPnlHfpVJhOHwCfYIc",
  newEmail: "sebastien@trosset.net",
  // Six figures with no repeat and no run, so a fixture diff that drops or
  // reorders one is visible rather than plausible.
  code: "148293",
} as const;

/** One of each kind that is emailed, in the words `waitingLine` gives it. */
function sampleLines(locale: string): string[] {
  const about = (
    type: NotificationEntry["type"],
    actorLabel: string,
    payload: NotificationEntry["payload"],
  ) =>
    waitingLine(
      {
        id: "",
        groupId: "",
        type,
        category: "invitations",
        entityType: "",
        entityId: null,
        actorLabel,
        payload,
        createdAt: new Date(0),
        readAt: null,
      },
      resolveLocale(locale),
    );
  const merge = {
    kind: "merge",
    groupName: "Flat",
    keptName: "Ben",
    mergedName: "Benji",
  } as const;

  return [
    about("reminder.received", "Ada", {
      kind: "reminder",
      groupName: "Flat",
      debts: [{ amount: "4217", currency: "EUR" }],
      creditorName: "Ada",
      message: "Could you send me the money?",
    }),
    about("invitation.received", "Blaise", {
      kind: "invitation",
      groupName: "Ski trip",
      seatName: "Ben",
    }),
    about("merge.requested", "Ada", merge),
    about("merge.confirm_requested", "Ben", merge),
  ];
}

/** Keyed by the fixture file names; the four link emails reuse the handoff's. */
export function renderAll(locale: string): Record<string, RenderedEmail> {
  return {
    "verify-code-email": renderVerifyCodeEmail({
      locale,
      origin: ORIGIN,
      code: SAMPLE.code,
    }),
    "sign-in-code-email": renderSignInCodeEmail({
      locale,
      origin: ORIGIN,
      code: SAMPLE.code,
    }),
    "reset-password-email": renderPasswordResetEmail({
      locale,
      origin: ORIGIN,
      url: `${ORIGIN}/reset-password?token=${SAMPLE.resetToken}`,
    }),
    "verify-email": renderVerifyEmail({
      locale,
      origin: ORIGIN,
      url: `${ORIGIN}/verify-email?token=${SAMPLE.verifyToken}`,
    }),
    "confirm-new-email": renderEmailChangeEmail({
      locale,
      origin: ORIGIN,
      url: `${ORIGIN}/confirm-email?token=${SAMPLE.changeToken}`,
    }),
    "email-change-notice": renderEmailChangeNoticeEmail({
      locale,
      origin: ORIGIN,
      newEmail: SAMPLE.newEmail,
      recoverUrl: `${ORIGIN}/forgot-password`,
    }),
    "password-set-notice": renderSecurityNoticeEmail({
      locale,
      origin: ORIGIN,
      event: "passwordSet",
      url: `${ORIGIN}/forgot-password`,
    }),
    "passkey-added-notice": renderSecurityNoticeEmail({
      locale,
      origin: ORIGIN,
      event: "passkeyAdded",
      url: `${ORIGIN}/settings/security`,
    }),
    "waiting-notifications": renderWaitingEmail({
      locale,
      origin: ORIGIN,
      url: `${ORIGIN}/notifications`,
      lines: sampleLines(locale),
    }),
    "waiting-notification-single": renderWaitingEmail({
      locale,
      origin: ORIGIN,
      url: `${ORIGIN}/notifications`,
      lines: sampleLines(locale).slice(0, 1),
    }),
  };
}
