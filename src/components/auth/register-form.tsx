"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { Smartphone } from "lucide-react";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { registerAction } from "@/modules/auth/actions";
import {
  containsIdentity,
  isCommonPassword,
} from "@/modules/auth/common-passwords";
import { useProofOfWork } from "@/components/auth/use-proof-of-work";
import { AppleSignInButton } from "./apple-sign-in-button";
import { SsoSignInButton } from "./sso-sign-in-button";
import { describedBy, useRefusalFocus } from "./use-refusal-focus";

/** The refusal's id, which the address field is described by. */
const FORM_ERROR_ID = "register-error";

/**
 * Field messages are catalogue keys rather than prose, translated at render
 * time — see `sign-in-form.tsx` for the same pattern.
 */
const schema = z
  .object({
    name: z.string().trim().min(1, "name").max(120),
    email: z.email("email"),
    password: z.string().min(10, "passwordMin").max(512, "passwordMax"),
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "mismatch",
  })
  /*
   * The server's two other rules, run here first.
   *
   * `assertPasswordPolicy` refuses a password everybody guesses and one made
   * of the name or the address, and the form only said "at least 10
   * characters" — so those two refusals arrived as a red banner after submit,
   * from a rule nobody had been told about. Same list, same check, under the
   * field, before the round trip.
   */
  .superRefine((value, context) => {
    if (isCommonPassword(value.password)) {
      context.addIssue({
        code: "custom",
        path: ["password"],
        message: "passwordCommon",
      });
    } else if (
      containsIdentity(value.password, {
        email: value.email,
        name: value.name,
      })
    ) {
      context.addIssue({
        code: "custom",
        path: ["password"],
        message: "passwordPersonal",
      });
    }
  });

type FormValues = z.infer<typeof schema>;

type ValidationKey =
  | "name"
  | "email"
  | "passwordMin"
  | "passwordMax"
  | "passwordCommon"
  | "passwordPersonal"
  | "mismatch";

export function RegisterForm({
  appleEnabled = false,
  ssoName = null,
  guestName = null,
  waitingGroups = [],
}: {
  appleEnabled?: boolean;
  /** What to call the single sign-on provider; null when there is none. */
  ssoName?: string | null;
  /** The name the group already knows a guest by, prefilled for them. */
  guestName?: string | null;
  /**
   * The groups this browser holds a guest seat in, by name and seat name.
   * Shown under "Check your email" when the address must be confirmed first
   * (board B4): they wait here, as guest places, for the first sign-in on
   * this device.
   */
  waitingGroups?: readonly { name: string; seatName: string }[];
}) {
  const router = useRouter();
  const t = useTranslations("register");
  const tCommon = useTranslations("common");
  const tValidation = useTranslations("register.validation");
  const [formError, setFormError] = useState<string | null>(null);
  const [verificationSent, setVerificationSent] = useState(false);
  // Starts hashing as soon as this renders, so on an instance that asks for a
  // proof of work the answer is ready long before anyone finishes typing. On
  // one that does not, this is a single request that answers "no" and stops.
  const { solution } = useProofOfWork();

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: {
      name: guestName ?? "",
      email: "",
      password: "",
      confirmPassword: "",
    },
  });

  const fieldError = (field: keyof FormValues): string | null => {
    const message = form.formState.errors[field]?.message;
    return message ? tValidation(message as ValidationKey) : null;
  };

  /*
   * Every refusal sends the caret to the address. The password rules are all
   * checked above before anything is sent, so what the server can still say
   * no to is the address being taken — the one thing here worth retyping — or
   * something no field can fix: registration closed, too many attempts. Those
   * leave the caret on the same field rather than on nothing.
   */
  const [refused, refuse] = useRefusalFocus<"email">((field) =>
    form.setFocus(field, { shouldSelect: true }),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    refuse(null);
    const result = await registerAction({
      name: values.name,
      email: values.email,
      password: values.password,
      proofOfWork: await solution(),
    });

    if (!result.ok) {
      setFormError(result.error ?? t("createFailed"));
      refuse("email");
      return;
    }

    if (result.data?.verificationRequired) {
      // With SMTP configured the account needs email verification before it
      // can sign in, so show a confirmation notice instead of signing in. A
      // guest keeps their seats until then; they are offered at the first
      // sign-in on this device (board B4).
      setVerificationSent(true);
      return;
    }

    // Home, which opens on "Bring your groups into your account" when this
    // browser holds guest seats: nothing has been linked yet.
    router.push("/dashboard");
    router.refresh();
  });

  if (verificationSent) {
    return (
      <div className="space-y-4">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("checkEmailTitle")}
        </h1>
        <p className="text-sm text-muted-foreground">
          {t.rich("checkEmailBody", {
            email: () => (
              <span className="font-medium text-foreground">
                {form.getValues("email")}
              </span>
            ),
          })}
        </p>
        {waitingGroups.length > 0 && (
          <section className="flex flex-col gap-3 rounded-xl border bg-popover px-4 py-3.5 shadow-raised">
            <span className="flex items-start gap-2 text-sm font-medium">
              <Smartphone
                aria-hidden="true"
                className="mt-0.5 size-4 shrink-0 text-muted-foreground"
              />
              {t("waitTitle", { count: waitingGroups.length })}
            </span>
            <p className="text-sm text-muted-foreground">{t("waitBody")}</p>
            <ul className="overflow-hidden rounded-xl border">
              {waitingGroups.map((group) => (
                <li
                  key={`${group.name}-${group.seatName}`}
                  className="flex items-center justify-between gap-3 border-t px-3.5 py-3 first:border-t-0"
                >
                  <span className="truncate text-sm font-medium">
                    {group.name}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {t("waitSeat", { name: group.seatName })}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        )}
        <Button
          render={<Link href="/sign-in" />}
          variant="outline"
          className="w-full"
        >
          {t("backToSignIn")}
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("title")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
      </div>

      {formError && (
        <Alert id={FORM_ERROR_ID} variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}

      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <Label htmlFor="name">{t("name")}</Label>
          <Input
            id="name"
            autoComplete="name"
            // Also on the element, not only in `defaultValues`: that one is
            // applied on mount, so the server's HTML would otherwise ship an
            // empty field and fill it a frame later.
            defaultValue={guestName ?? undefined}
            aria-invalid={Boolean(form.formState.errors.name)}
            aria-describedby={
              form.formState.errors.name
                ? "name-error"
                : guestName
                  ? "name-hint"
                  : undefined
            }
            {...form.register("name")}
          />
          {guestName && !fieldError("name") && (
            <p id="name-hint" className="text-xs text-muted-foreground">
              {t("guestNameHint")}
            </p>
          )}
          {fieldError("name") && (
            <p id="name-error" className="text-sm text-destructive-ink">
              {fieldError("name")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="email">{t("email")}</Label>
          <Input
            id="email"
            type="email"
            autoComplete="username"
            aria-invalid={Boolean(form.formState.errors.email)}
            aria-describedby={describedBy(
              form.formState.errors.email && "email-error",
              formError && refused === "email" && FORM_ERROR_ID,
            )}
            {...form.register("email")}
          />
          {fieldError("email") && (
            <p id="email-error" className="text-sm text-destructive-ink">
              {fieldError("email")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="password">{t("password")}</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            aria-invalid={Boolean(form.formState.errors.password)}
            // The rule, then what is wrong with this attempt at it: a screen
            // reader returning to the field hears both, as the eye sees both.
            aria-describedby={
              form.formState.errors.password
                ? "password-hint password-error"
                : "password-hint"
            }
            {...form.register("password")}
          />
          <p id="password-hint" className="text-xs text-muted-foreground">
            {t("passwordHint")}
          </p>
          {fieldError("password") && (
            <p id="password-error" className="text-sm text-destructive-ink">
              {fieldError("password")}
            </p>
          )}
        </div>

        <div className="space-y-2">
          <Label htmlFor="confirmPassword">{t("confirmPassword")}</Label>
          <Input
            id="confirmPassword"
            type="password"
            autoComplete="new-password"
            aria-invalid={Boolean(form.formState.errors.confirmPassword)}
            aria-describedby={
              form.formState.errors.confirmPassword
                ? "confirmPassword-error"
                : undefined
            }
            {...form.register("confirmPassword")}
          />
          {fieldError("confirmPassword") && (
            <p
              id="confirmPassword-error"
              className="text-sm text-destructive-ink"
            >
              {fieldError("confirmPassword")}
            </p>
          )}
        </div>

        <Button
          type="submit"
          className="w-full"
          disabled={form.formState.isSubmitting}
        >
          <BusyLabel busy={form.formState.isSubmitting}>
            {t("submit")}
          </BusyLabel>
        </Button>
      </form>

      {(appleEnabled || ssoName !== null) && (
        <>
          <div className="flex items-center gap-3">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs text-muted-foreground uppercase">
              {tCommon("or")}
            </span>
            <span className="h-px flex-1 bg-border" />
          </div>

          <div className="space-y-2">
            {ssoName !== null && (
              <SsoSignInButton providerName={ssoName} intent="signUp" />
            )}
            {appleEnabled && <AppleSignInButton intent="signUp" />}
          </div>
        </>
      )}

      <p className="text-center text-sm text-muted-foreground">
        {t("haveAccount")}{" "}
        <Link
          href="/sign-in"
          className="text-foreground underline underline-offset-4"
        >
          {t("signIn")}
        </Link>
      </p>
    </div>
  );
}
