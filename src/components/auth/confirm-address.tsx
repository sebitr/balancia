import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  CONFIRM_EMAIL_PATH,
  PASSWORD_FIELD,
  TOKEN_FIELD,
  VERIFY_EMAIL_PATH,
  type Problem,
} from "@/modules/auth/mailed-link";

/**
 * "Confirm this address?" — what a mailed link opens on in a browser that is
 * not already known to be the account's own.
 *
 * Both screens are written for somebody who may never have heard of the
 * account, so they say what the form does to them: which address, and that it
 * will belong to an account somebody set up. Nothing that person typed is on
 * them. Their name would be the obvious thing to add and is the one thing not
 * to: it is a stranger's words, under Balancia's heading, aimed at whoever they
 * chose.
 *
 * Leaving is not a button, because leaving takes nothing. A "No" that did
 * something would have to be pressed to be safe.
 *
 * Server components and plain HTML forms, like the consent screen: no script
 * has to run for them, and the token is posted from the form it was drawn
 * into, so what is confirmed is the address above the button.
 */

const PROBLEM_ID = "confirm-address-problem";

/**
 * A new account's address, for the password chosen at sign-up.
 *
 * The password is what says the account is the reader's own, which a button
 * cannot: somebody else can have begun it again since they signed up, and they
 * would press "yes, that was me" and be right. Somebody who does not know it
 * is offered a reset, which proves the address and sets a password of theirs.
 */
export async function ConfirmNewAccount({
  address,
  token,
  problem = null,
}: {
  address: string;
  token: string;
  problem?: Problem | null;
}) {
  const t = await getTranslations("confirmAddress");

  return (
    <form method="post" action={VERIFY_EMAIL_PATH} className="space-y-6">
      <Opening
        title={t("title")}
        lead={t("newAccountLead")}
        address={address}
        token={token}
      />
      <p className="text-sm text-pretty">{t("newAccountEffect")}</p>

      {problem && (
        <Alert id={PROBLEM_ID} variant="destructive">
          <AlertDescription>
            {problem === "tooMany" ? t("tooMany") : t("wrongPassword")}
          </AlertDescription>
        </Alert>
      )}

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <Label htmlFor="password">{t("password")}</Label>
          <Link
            href="/forgot-password"
            prefetch={false}
            className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground"
          >
            {t("forgotPassword")}
          </Link>
        </div>
        <Input
          id="password"
          name={PASSWORD_FIELD}
          type="password"
          autoComplete="current-password"
          required
          // Back to it after a refusal, and not on arrival: a phone would
          // open its keyboard over the lines that say what this is.
          autoFocus={problem !== null}
          aria-invalid={problem === "password"}
          aria-describedby={problem ? PROBLEM_ID : undefined}
        />
      </div>

      <Closing submit={t("newAccountSubmit")} notYou={t("notYou")} />
    </form>
  );
}

/** The address an account that already exists is moving to, for one button. */
export async function ConfirmMove({
  address,
  token,
}: {
  address: string;
  token: string;
}) {
  const t = await getTranslations("confirmAddress");

  return (
    <form method="post" action={CONFIRM_EMAIL_PATH} className="space-y-6">
      <Opening
        title={t("title")}
        lead={t("moveLead")}
        address={address}
        token={token}
      />
      <p className="text-sm text-pretty">{t("moveEffect")}</p>
      <Closing submit={t("moveSubmit")} notYou={t("notYou")} />
    </form>
  );
}

function Opening({
  title,
  lead,
  address,
  token,
}: {
  title: string;
  lead: string;
  address: string;
  token: string;
}) {
  return (
    <>
      <input type="hidden" name={TOKEN_FIELD} value={token} />
      <div className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {title}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">{lead}</p>
      </div>
      <p className="rounded-xl bg-card p-3.5 text-sm font-medium [overflow-wrap:anywhere] text-card-foreground ring-1 ring-foreground/10">
        {address}
      </p>
    </>
  );
}

function Closing({ submit, notYou }: { submit: string; notYou: string }) {
  return (
    <div className="space-y-3">
      <Button type="submit" className="w-full">
        {submit}
      </Button>
      <p className="text-sm text-pretty text-muted-foreground">{notYou}</p>
    </div>
  );
}

/**
 * The head of both pages: out of every index, and no referrer to anybody else.
 *
 * `same-origin` and not `no-referrer`, which looks stricter and would break the
 * button: under that policy a browser posts a form with `Origin: null`, and
 * `proxy.ts` refuses a POST whose origin is not this server's. Nothing is lost
 * by it, the token not being in this page's address to begin with.
 */
export async function confirmAddressMetadata(): Promise<Metadata> {
  const t = await getTranslations("confirmAddress");
  return {
    title: t("metaTitle"),
    robots: { index: false, follow: false },
    referrer: "same-origin",
  };
}
