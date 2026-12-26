import { emailTranslator, resolveLocale } from "@/i18n/emails";
import { fonts, palette } from "./tokens";
import {
  button,
  cell,
  codePanel,
  divider,
  emailDocument,
  escapeHtml,
  linkFallback,
  paragraph,
  warningPanel,
  type ResponsiveClass,
} from "./layout";

/**
 * The nine emails, in HTML and in plain text.
 *
 * Every one is sent in the recipient's language, so nothing here is a literal
 * string of copy: the catalogues under `emails.*` are the source, and the
 * layout module is the source of the markup. What is left in this file is the
 * arrangement — which paragraph at which size, in which order, with how much
 * space above it — which is the part the design specifies per email.
 *
 * Both bodies are always produced. A client that refuses HTML, or a reader who
 * has turned it off, gets the same information in the same order with the URL
 * on its own line; neither version is a summary of the other.
 */

/**
 * What the log calls each email.
 *
 * Fixed names and not strings, because a subject is no name at all: a code's
 * carries the code, and a waiting email's carries people's names. Being a list
 * of literals is what stops either from being written into one.
 */
export type EmailName =
  | "Confirmation code"
  | "Sign-in code"
  | "Confirm an address"
  | "Password reset"
  | "Confirm a new address"
  | "Address change notice"
  | "Password set notice"
  | "Passkey added notice"
  | "What waits for somebody";

export interface RenderedEmail {
  readonly logAs: EmailName;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** The type scale, so a size is chosen from the set rather than invented. */
const type = {
  display: { size: 32, leading: 38, color: palette.ink, font: fonts.serif },
  // Four points below `display` because Verdana's figures stand a good deal
  // taller than Georgia's at a given size; this is the same optical size the
  // code had when it was set in the serif face, not a quieter one.
  code: { size: 28, leading: 34, color: palette.ink, font: fonts.figures },
  lead: { size: 19, leading: 28, color: palette.ink },
  bodyLarge: { size: 17, leading: 26, color: palette.ink },
  secondary: { size: 15, leading: 22, color: palette.mutedInk },
  small: { size: 14, leading: 21, color: palette.mutedInk },
  closing: { size: 13, leading: 20, color: palette.mutedInk },
} as const;

/**
 * The three emails that end in a link the reader has to open.
 *
 * They differ in their copy and in a few pixels of padding, and in nothing
 * else, so they are one function rather than three near-copies. The welcome
 * email leads with the set's one serif line, which is what `display` carries.
 */
function linkEmail(options: {
  locale: string | null | undefined;
  origin: string;
  url: string;
  /** The `<title>`, which is not the subject line: shorter, and rarely seen. */
  title: string;
  preheader: string;
  display?: string;
  lead: string;
  leadSize: typeof type.lead | typeof type.bodyLarge;
  /** Absent on the welcome email, which says everything in one line. */
  sub?: { text: string; leading: number };
  buttonLabel: string;
  fallbackLabel: string;
  closing: string;
  /** The design gives each email its own rhythm; these are not shared. */
  spacing: { lead: string; sub?: string; button: string };
}): string {
  const rows: string[] = [];
  const responsive: ResponsiveClass[] = ["fallback"];

  if (options.display) {
    responsive.push("display");
    rows.push(
      cell(
        options.spacing.lead,
        paragraph(escapeHtml(options.display), {
          ...type.display,
          letterSpacing: "-0.5px",
          className: "display",
        }),
      ),
    );
    rows.push(
      cell(
        "20px 32px 0",
        paragraph(escapeHtml(options.lead), options.leadSize),
      ),
    );
  } else {
    rows.push(
      cell(
        options.spacing.lead,
        paragraph(escapeHtml(options.lead), options.leadSize),
      ),
    );
  }

  if (options.sub && options.spacing.sub) {
    rows.push(
      cell(
        options.spacing.sub,
        paragraph(escapeHtml(options.sub.text), {
          ...type.secondary,
          leading: options.sub.leading,
        }),
      ),
    );
  }

  rows.push(
    cell(options.spacing.button, button(options.url, options.buttonLabel)),
  );
  rows.push(
    cell("24px 32px 0", linkFallback(options.url, options.fallbackLabel)),
  );
  rows.push(cell("24px 32px 0", divider()));
  rows.push(
    cell("20px 32px 32px", paragraph(escapeHtml(options.closing), type.small), {
      last: true,
    }),
  );

  return emailDocument({
    lang: resolveLocale(options.locale),
    origin: options.origin,
    title: options.title,
    preheader: options.preheader,
    linkColor: palette.link,
    responsive,
    rows,
  });
}

/**
 * The two emails that end in six digits rather than a link.
 *
 * A code is read, not clicked, so the shape is inverted: the digits are the
 * largest thing on the page, spaced apart so they can be transcribed a glance
 * at a time, and there is no button to press and no URL to fall back to. They
 * are the one thing in the set that does not use a brand face at all: legible
 * figures beat characterful ones when a 1 that reads as a 7 costs somebody
 * their account. See `fonts.figures` for what that rules out and why.
 *
 * The digits sit in `codePanel`, which is as close to a copy button as a
 * message can get without JavaScript — see that function for why, and for why
 * its label carries the word "code".
 *
 * Nothing here links anywhere. That is deliberate: an email that asks for a
 * code and also offers a button teaches the reader that both are normal, which
 * is precisely the habit a phishing mail relies on.
 */
function codeEmail(options: {
  locale: string | null | undefined;
  origin: string;
  code: string;
  title: string;
  preheader: string;
  lead: string;
  /** The panel's own label, which is shared between the two code emails. */
  codeLabel: string;
  sub: string;
  closing: string;
}): string {
  const rows: string[] = [
    cell("36px 32px 0", paragraph(escapeHtml(options.lead), type.lead)),
    cell(
      "20px 32px 0",
      codePanel(
        options.codeLabel,
        paragraph(escapeHtml(options.code), {
          ...type.code,
          weight: "bold",
          // Wide enough that each figure is read on its own, which is how a
          // code gets copied correctly onto a phone held in the other hand.
          letterSpacing: "6px",
          className: "code",
          selectable: true,
        }),
      ),
    ),
    cell("16px 32px 0", paragraph(escapeHtml(options.sub), type.secondary)),
    cell("24px 32px 0", divider()),
    cell("20px 32px 32px", paragraph(escapeHtml(options.closing), type.small), {
      last: true,
    }),
  ];

  return emailDocument({
    lang: resolveLocale(options.locale),
    origin: options.origin,
    title: options.title,
    preheader: options.preheader,
    linkColor: palette.link,
    responsive: ["panel", "code"],
    rows,
  });
}

/** The code that confirms a new account's address, typed back into the flow. */
export function renderVerifyCodeEmail(input: {
  locale: string | null | undefined;
  origin: string;
  code: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);

  return {
    logAs: "Confirmation code",
    subject: t("verifyCode.subject", { code: input.code }),
    text: t("verifyCode.text", { code: input.code }),
    html: codeEmail({
      locale: input.locale,
      origin: input.origin,
      code: input.code,
      title: t("verifyCode.title"),
      preheader: t("verifyCode.preheader"),
      lead: t("verifyCode.lead"),
      codeLabel: t("codeLabel"),
      sub: t("verifyCode.sub"),
      closing: t("verifyCode.closing"),
    }),
  };
}

/** The code that signs an account in when it has no password to type. */
export function renderSignInCodeEmail(input: {
  locale: string | null | undefined;
  origin: string;
  code: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);

  return {
    logAs: "Sign-in code",
    subject: t("signInCode.subject", { code: input.code }),
    text: t("signInCode.text", { code: input.code }),
    html: codeEmail({
      locale: input.locale,
      origin: input.origin,
      code: input.code,
      title: t("signInCode.title"),
      preheader: t("signInCode.preheader"),
      lead: t("signInCode.lead"),
      codeLabel: t("codeLabel"),
      sub: t("signInCode.sub"),
      closing: t("signInCode.closing"),
    }),
  };
}

/** Welcome, and confirm the address the account was created with. */
export function renderVerifyEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  url: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);
  const subject = t("verify.subject");

  return {
    logAs: "Confirm an address",
    subject,
    text: t("verify.text", { url: input.url }),
    html: linkEmail({
      locale: input.locale,
      origin: input.origin,
      url: input.url,
      title: t("verify.title"),
      preheader: t("verify.preheader"),
      display: t("verify.display"),
      lead: t("verify.body"),
      leadSize: type.bodyLarge,
      buttonLabel: t("verify.button"),
      fallbackLabel: t("fallbackLabel"),
      closing: t("verify.closing"),
      spacing: { lead: "40px 32px 0", button: "20px 32px 0" },
    }),
  };
}

/** Set a new password after forgetting the old one. */
export function renderPasswordResetEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  url: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);
  const subject = t("reset.subject");

  return {
    logAs: "Password reset",
    subject,
    text: t("reset.text", { url: input.url }),
    html: linkEmail({
      locale: input.locale,
      origin: input.origin,
      url: input.url,
      title: t("reset.title"),
      preheader: t("reset.preheader"),
      lead: t("reset.lead"),
      leadSize: type.lead,
      sub: { text: t("reset.sub"), leading: 22 },
      buttonLabel: t("reset.button"),
      fallbackLabel: t("fallbackLabel"),
      closing: t("reset.closing"),
      // The one email whose lead cell carries bottom padding of its own.
      spacing: {
        lead: "36px 32px 8px",
        sub: "20px 32px 0",
        button: "16px 32px 0",
      },
    }),
  };
}

/** Sent to the address an account is being moved *to*. */
export function renderEmailChangeEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  url: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);
  const subject = t("emailChange.subject");

  return {
    logAs: "Confirm a new address",
    subject,
    text: t("emailChange.text", { url: input.url }),
    html: linkEmail({
      locale: input.locale,
      origin: input.origin,
      url: input.url,
      title: t("emailChange.title"),
      preheader: t("emailChange.preheader"),
      lead: t("emailChange.lead"),
      leadSize: type.lead,
      sub: { text: t("emailChange.sub"), leading: 23 },
      buttonLabel: t("emailChange.button"),
      fallbackLabel: t("fallbackLabel"),
      closing: t("emailChange.closing"),
      spacing: {
        lead: "36px 32px 0",
        sub: "18px 32px 0",
        button: "16px 32px 0",
      },
    }),
  };
}

/**
 * The three emails that say something happened, rather than ask for something.
 *
 * None has a primary button, because there is nothing to confirm: whoever did
 * the thing is done, and the only reader with something left to do is the one
 * it was done *to*. That single action is defensive, and it sits in the tinted
 * panel rather than competing with a button that would look like the thing to
 * do.
 */
function noticeEmail(options: {
  locale: string | null | undefined;
  origin: string;
  logAs: EmailName;
  subject: string;
  title: string;
  preheader: string;
  /** Already markup: whatever it interpolates has been escaped. */
  lead: string;
  sub: string;
  warning: { title: string; body: string; href: string; linkLabel: string };
  closing: string;
  text: string;
}): RenderedEmail {
  const rows = [
    cell("36px 32px 0", paragraph(options.lead, type.lead)),
    cell(
      "18px 32px 0",
      paragraph(escapeHtml(options.sub), { ...type.secondary, leading: 23 }),
    ),
    cell("24px 32px 0", warningPanel(options.warning)),
    cell(
      "24px 32px 32px",
      paragraph(escapeHtml(options.closing), type.closing),
      { last: true },
    ),
  ];

  return {
    logAs: options.logAs,
    subject: options.subject,
    text: options.text,
    html: emailDocument({
      lang: resolveLocale(options.locale),
      origin: options.origin,
      title: options.title,
      preheader: options.preheader,
      // The whole email's accent, so the one link in it is not coral on a
      // message that is otherwise about something having gone wrong.
      linkColor: palette.destructive,
      responsive: ["panel"],
      rows,
    }),
  };
}

/** Sent to the address an account is being moved *away from*. */
export function renderEmailChangeNoticeEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  newEmail: string;
  /** Where someone who did not ask for this should go. */
  recoverUrl: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);

  return noticeEmail({
    locale: input.locale,
    origin: input.origin,
    logAs: "Address change notice",
    subject: t("emailChangeNotice.subject"),
    title: t("emailChangeNotice.title"),
    preheader: t("emailChangeNotice.preheader"),
    /*
     * `markup` rather than a pre-wrapped parameter: the emphasis belongs to
     * the sentence, and where it falls is a decision for whoever writes the
     * sentence in each language. It does not escape what it interpolates, so
     * the address is escaped here — a `z.email()` value cannot carry a
     * bracket, but nothing about this function guarantees its caller
     * validated one.
     */
    lead: t.markup("emailChangeNotice.lead", {
      email: escapeHtml(input.newEmail),
      strong: (chunks) => `<strong style="font-weight:bold">${chunks}</strong>`,
    }),
    sub: t("emailChangeNotice.sub"),
    warning: {
      title: t("emailChangeNotice.warningTitle"),
      body: t("emailChangeNotice.warningBody"),
      href: input.recoverUrl,
      linkLabel: t("emailChangeNotice.warningLink"),
    },
    closing: t("emailChangeNotice.closing"),
    text: t("emailChangeNotice.text", {
      email: input.newEmail,
      url: input.recoverUrl,
    }),
  });
}

/** What was done to an account that its owner is told about afterwards. */
export type SecurityEvent = "passwordSet" | "passkeyAdded";

const SECURITY_NOTICE_NAME: Record<SecurityEvent, EmailName> = {
  passwordSet: "Password set notice",
  passkeyAdded: "Passkey added notice",
};

/**
 * Sent once a way into an account has changed, to the account's own address.
 *
 * The two point at different places on purpose. A password somebody else set
 * is undone by resetting it. A passkey somebody else added is not: a reset
 * leaves passkeys alone (`endBorrowedAccess`), so that one is sent to the
 * screen where the passkey can be removed and the password replaced, in that
 * order — the password is what then signs everybody else out.
 */
export function renderSecurityNoticeEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  event: SecurityEvent;
  /** Where someone who did not do this should go. */
  url: string;
}): RenderedEmail {
  const t = emailTranslator(input.locale);
  const { event } = input;

  return noticeEmail({
    locale: input.locale,
    origin: input.origin,
    logAs: SECURITY_NOTICE_NAME[event],
    subject: t(`${event}.subject`),
    title: t(`${event}.title`),
    preheader: t(`${event}.preheader`),
    lead: escapeHtml(t(`${event}.lead`)),
    sub: t(`${event}.sub`),
    warning: {
      title: t(`${event}.warningTitle`),
      body: t(`${event}.warningBody`),
      href: input.url,
      linkLabel: t(`${event}.warningLink`),
    },
    closing: t(`${event}.closing`),
    text: t(`${event}.text`, { url: input.url }),
  });
}

/**
 * What waits for somebody in the app, unread: the one email here that is not
 * about getting into an account, and the one with a switch in the app.
 *
 * With one thing waiting the subject is that thing, which is what lets the
 * reader decide from the list; with several it is how many. There is no link
 * back to the page as text, as there is under a button that carries a token:
 * it is one address, and the plain-text part has it.
 */
export function renderWaitingEmail(input: {
  locale: string | null | undefined;
  /** The instance's public origin, which the header mark is served from. */
  origin: string;
  /** The inbox, where all of it is answered. */
  url: string;
  /**
   * One sentence for each, already in the reader's language and on one line
   * (`waitingLine`). Not markup: the names in them were typed by people.
   */
  lines: readonly string[];
}): RenderedEmail {
  const t = emailTranslator(input.locale);
  const count = input.lines.length;
  const title = t("waiting.title", { count });

  return {
    logAs: "What waits for somebody",
    subject: count === 1 ? input.lines[0]! : title,
    text: t("waiting.text", {
      count,
      lines: input.lines.map((line) => `- ${line}`).join("\n"),
      url: input.url,
    }),
    html: emailDocument({
      lang: resolveLocale(input.locale),
      origin: input.origin,
      title,
      preheader: t("waiting.preheader"),
      linkColor: palette.link,
      responsive: [],
      rows: [
        cell(
          "36px 32px 8px",
          paragraph(escapeHtml(t("waiting.lead", { count })), type.lead),
        ),
        ...input.lines.map((line) =>
          cell("12px 32px 0", paragraph(escapeHtml(line), type.bodyLarge)),
        ),
        cell("24px 32px 0", button(input.url, t("waiting.button"))),
        cell("24px 32px 0", divider()),
        cell(
          "20px 32px 32px",
          paragraph(escapeHtml(t("waiting.closing")), type.closing),
          { last: true },
        ),
      ],
    }),
  };
}
