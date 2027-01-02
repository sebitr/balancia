"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { BusyLabel } from "@/components/ui/busy-label";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmSheet } from "./confirm-sheet";
import {
  changePasswordAction,
  setFirstPasswordAction,
  unlinkAppleAction,
  unlinkOidcAction,
} from "@/modules/auth/actions";
import { APPLE_START_PATH } from "@/modules/auth/apple-paths";
import { OIDC_START_PATH } from "@/modules/auth/oidc-paths";
import { cn } from "@/lib/utils";

/**
 * The ways in that are not a passkey.
 *
 * Every row reads the same way — what it is, what state it is in, and one pill
 * that changes that state — because from the reader's side they are the same
 * kind of thing: a second way into the account for the day the first one is
 * not to hand.
 *
 * A password that does not exist yet has no current one to ask for, so the
 * same pill opens a form with a single field and `setFirstPasswordAction`
 * behind it. It was a link to `/forgot-password` once, which turns a signed-in
 * reader away to the dashboard and has nothing to mail on an instance with no
 * mail server: an account that signed up with a passkey could never add one.
 */
export function FallbacksCard({
  hasPassword,
  appleEnabled,
  appleLinked,
  ssoName = null,
  ssoLinked = false,
}: {
  hasPassword: boolean;
  appleEnabled: boolean;
  appleLinked: boolean;
  /** What to call the single sign-on provider; null when there is none. */
  ssoName?: string | null;
  ssoLinked?: boolean;
}) {
  const t = useTranslations("userSettings");
  const [changing, setChanging] = useState(false);

  return (
    <section className="shrink-0 overflow-hidden rounded-xl bg-card text-card-foreground ring-1 ring-foreground/10">
      <div className="flex items-start justify-between gap-3 px-4 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium">{t("password")}</p>
          <p className="text-xs text-pretty text-muted-foreground">
            {hasPassword ? t("passwordHelp") : t("passwordNotSet")}
          </p>
        </div>
        <Pill onClick={() => setChanging((open) => !open)}>
          {changing
            ? t("cancel")
            : hasPassword
              ? t("change")
              : t("passwordSet")}
        </Pill>
      </div>

      {changing && (
        <PasswordForm
          hasPassword={hasPassword}
          onDone={() => setChanging(false)}
        />
      )}

      {ssoName !== null && <SsoRow name={ssoName} linked={ssoLinked} />}

      {appleEnabled && <AppleRow linked={appleLinked} />}
    </section>
  );
}

/**
 * Current and new, in the order the reader will type them. An account with no
 * password yet has no current one, so it gets the new field alone.
 */
function PasswordForm({
  hasPassword,
  onDone,
}: {
  hasPassword: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("userSettings");
  const tErrors = useTranslations("auth.errors");
  const router = useRouter();
  const fieldId = useId();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      const result = hasPassword
        ? await changePasswordAction({
            currentPassword: current,
            newPassword: next,
          })
        : await setFirstPasswordAction({ newPassword: next });
      if (!result.ok) {
        toast.error(result.error ?? tErrors("generic"));
        return;
      }
      toast.success(t(hasPassword ? "passwordChanged" : "passwordWasSet"));
      router.refresh();
      setCurrent("");
      setNext("");
      onDone();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={submit}
      className="space-y-2.5 border-t border-border px-4 py-3.5"
    >
      {hasPassword && (
        <Input
          id={`${fieldId}-current`}
          type="password"
          autoComplete="current-password"
          value={current}
          onChange={(event) => setCurrent(event.target.value)}
          aria-label={t("passwordCurrent")}
          placeholder={t("passwordCurrent")}
          className="h-10 rounded-xl"
        />
      )}
      <Input
        id={`${fieldId}-new`}
        type="password"
        autoComplete="new-password"
        value={next}
        onChange={(event) => setNext(event.target.value)}
        aria-label={t("passwordNew")}
        placeholder={t("passwordNew")}
        className="h-10 rounded-xl"
      />
      <Button
        type="submit"
        disabled={
          busy || (hasPassword && current.length === 0) || next.length < 10
        }
        className="h-10 w-full rounded-xl text-sm lg:w-fit"
      >
        <BusyLabel busy={busy}>
          {t(hasPassword ? "passwordSave" : "passwordSaveFirst")}
        </BusyLabel>
      </Button>
      <p className="text-xs text-muted-foreground">{t("passwordPolicy")}</p>
    </form>
  );
}

function AppleRow({ linked }: { linked: boolean }) {
  const t = useTranslations("userSettings");
  const tApple = useTranslations("appleAccount");

  return (
    <ProviderRow
      linked={linked}
      title={t("appleTitle")}
      status={linked ? t("linked") : t("notLinked")}
      startPath={APPLE_START_PATH}
      unlinkAction={unlinkAppleAction}
      unlinkTitle={tApple("unlinkTitle")}
      unlinkBody={tApple("unlinkBody")}
      cancelLabel={tApple("unlinkCancel")}
      unlinkedMessage={tApple("unlinkedToast")}
      failedMessage={tApple("unlinkFailed")}
    />
  );
}

function SsoRow({ name, linked }: { name: string; linked: boolean }) {
  const t = useTranslations("userSettings");
  const tSso = useTranslations("ssoAccount");

  return (
    <ProviderRow
      linked={linked}
      title={t("ssoTitle", { provider: name })}
      status={linked ? t("linked") : t("notLinked")}
      startPath={OIDC_START_PATH}
      unlinkAction={unlinkOidcAction}
      unlinkTitle={tSso("unlinkTitle")}
      unlinkBody={tSso("unlinkBody", { provider: name })}
      cancelLabel={tSso("unlinkCancel")}
      unlinkedMessage={tSso("unlinkedToast")}
      failedMessage={tSso("unlinkFailed")}
    />
  );
}

/**
 * An outside provider is a round trip, so linking is an anchor and unlinking
 * is an action.
 */
function ProviderRow({
  linked,
  title,
  status,
  startPath,
  unlinkAction,
  unlinkTitle,
  unlinkBody,
  cancelLabel,
  unlinkedMessage,
  failedMessage,
}: {
  linked: boolean;
  title: string;
  status: string;
  startPath: string;
  unlinkAction: typeof unlinkAppleAction;
  unlinkTitle: string;
  unlinkBody: string;
  cancelLabel: string;
  unlinkedMessage: string;
  failedMessage: string;
}) {
  const router = useRouter();
  const t = useTranslations("userSettings");
  const [unlinking, setUnlinking] = useState(false);

  const unlink = async () => {
    const result = await unlinkAction();
    if (!result.ok) {
      toast.error(result.error ?? failedMessage);
      return;
    }
    toast.success(unlinkedMessage);
    setUnlinking(false);
    router.refresh();
  };

  return (
    <>
      <div className="flex items-start justify-between gap-3 border-t border-border px-4 py-3.5">
        <div className="min-w-0 space-y-0.5">
          <p className="text-sm font-medium">{title}</p>
          <p className="text-xs text-muted-foreground">{status}</p>
        </div>
        {linked ? (
          <Pill onClick={() => setUnlinking(true)}>{t("unlink")}</Pill>
        ) : (
          <Pill asLink href={startPath}>
            {t("link")}
          </Pill>
        )}
      </div>

      <ConfirmSheet
        open={unlinking}
        onOpenChange={setUnlinking}
        title={unlinkTitle}
        body={unlinkBody}
        confirmLabel={t("unlink")}
        cancelLabel={cancelLabel}
        destructive
        onConfirm={unlink}
      />
    </>
  );
}

const PILL = cn(
  "tap-target inline-flex h-7 shrink-0 items-center rounded-full border border-input px-2.5",
  "text-xs font-medium transition-colors hover:bg-wash-2",
  "focus-visible:ring-3 focus-visible:ring-ring focus-visible:outline-none",
);

function Pill({
  asLink,
  href,
  children,
  ...props
}: React.ComponentProps<"button"> & { asLink?: boolean; href?: string }) {
  if (asLink && href) {
    // An anchor, not a Link: `/forgot-password` is outside the settings
    // surface and a provider's start endpoint leaves the site altogether.
    return (
      <a href={href} className={PILL}>
        {children}
      </a>
    );
  }
  return (
    <button type="button" className={PILL} {...props}>
      {children}
    </button>
  );
}
