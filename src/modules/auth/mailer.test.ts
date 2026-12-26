import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvCache } from "@/lib/env";
import { logger } from "@/lib/logger";
import {
  renderSignInCodeEmail,
  renderVerifyCodeEmail,
} from "@/modules/auth/emails/templates";

const smtp = vi.hoisted(() => ({
  sent: [] as { subject: string }[],
  fails: false,
}));

vi.mock("nodemailer", () => ({
  default: {
    createTransport: () => ({
      sendMail: async (message: { subject: string }) => {
        if (smtp.fails) throw new Error("the mail server is down");
        smtp.sent.push(message);
      },
    }),
  },
}));

const { resetMailer, sendMail } = await import("@/modules/auth/mailer");

const CODE = "482913";
const written: string[] = [];

function configure(on: boolean): void {
  vi.stubEnv("SMTP_HOST", on ? "smtp.example.test" : undefined);
  vi.stubEnv("SMTP_FROM", on ? "balancia@example.test" : undefined);
  resetEnvCache();
  resetMailer();
}

beforeEach(() => {
  vi.stubEnv("AUTH_SECRET", "unit-only-secret-0123456789abcdef0123456789");
  vi.stubEnv("DATABASE_URL", "postgres://nobody@localhost:5432/none");
  vi.stubEnv("APP_URL", "http://localhost:3000");
  smtp.sent = [];
  smtp.fails = false;
  written.length = 0;
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
      written.push(inspect(args, { depth: 10 }));
    });
  }
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  resetEnvCache();
  resetMailer();
});

/**
 * A code sits in its email's subject, so that a phone shows it without the
 * message being opened. It opens the account for ten minutes, which is ten
 * minutes in which whoever reads the log must not find it there.
 */
describe.each([
  ["a sign-in code", renderSignInCodeEmail, "Sign-in code"],
  ["a confirmation code", renderVerifyCodeEmail, "Confirmation code"],
])("%s in the log", (_what, render, name) => {
  const send = () =>
    sendMail({
      to: "ada@example.test",
      ...render({ locale: "en", origin: "http://localhost:3000", code: CODE }),
    });

  it("is not there once the email is sent", async () => {
    configure(true);
    await send();
    expect(smtp.sent[0]!.subject).toContain(CODE);
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(name);
    expect(written[0]).not.toContain(CODE);
  });

  it("is not there when the mail server refuses it", async () => {
    configure(true);
    smtp.fails = true;
    await expect(send()).rejects.toThrow("Unable to send email");
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(name);
    expect(written[0]).not.toContain(CODE);
  });

  it("is not there when no mail server is configured", async () => {
    configure(false);
    await send();
    expect(written).toHaveLength(1);
    expect(written[0]).toContain(name);
    expect(written[0]).not.toContain(CODE);
  });
});
