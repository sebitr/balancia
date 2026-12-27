"use client";

import { useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { z } from "zod";
import { BusyLabel } from "@/components/ui/busy-label";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { resetPasswordAction } from "@/modules/auth/actions";
import { describedBy, useRefusalFocus } from "./use-refusal-focus";

/** The refusal's id, which the new password field is described by. */
const FORM_ERROR_ID = "reset-password-error";

/**
 * Chooses the new password, using the token from the emailed link.
 *
 * The token is spent on submit, not on arrival: a link that is merely opened —
 * by a mail client prefetching it, say — must still work when its owner gets
 * round to typing. Success ends every other session, which is why the screen
 * that follows sends them back to sign in rather than into the app.
 */
const schema = z
  .object({
    password: z.string().min(10, "passwordMin").max(512, "passwordMax"),
    confirmPassword: z.string(),
  })
  .refine((value) => value.password === value.confirmPassword, {
    path: ["confirmPassword"],
    message: "mismatch",
  });

type FormValues = z.infer<typeof schema>;

type ValidationKey = "passwordMin" | "passwordMax" | "mismatch";

export function ResetPasswordForm({ token }: { token: string }) {
  const t = useTranslations("resetPassword");
  const tValidation = useTranslations("register.validation");
  const tErrors = useTranslations("auth.errors");
  const [formError, setFormError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  const fieldError = (field: keyof FormValues): string | null => {
    const message = form.formState.errors[field]?.message;
    return message ? tValidation(message as ValidationKey) : null;
  };

  /*
   * Back to the new password on every refusal. The server holds it to two
   * rules this form cannot check — not a common password, not the account's
   * own name or address — and those are the refusals somebody can answer by
   * typing. A spent link cannot be answered here at all, and the caret is no
   * worse off in the field than on nothing.
   */
  const [refused, refuse] = useRefusalFocus<"password">((field) =>
    form.setFocus(field, { shouldSelect: true }),
  );

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    refuse(null);
    const result = await resetPasswordAction({
      token,
      password: values.password,
    });
    if (!result.ok) {
      setFormError(result.error ?? tErrors("generic"));
      refuse("password");
      return;
    }
    setDone(true);
  });

  if (done) {
    return (
      <div className="space-y-4">
        <h1 className="font-heading text-2xl font-semibold tracking-tight">
          {t("doneTitle")}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          {t("doneBody")}
        </p>
        <Button render={<Link href="/sign-in" />} className="w-full">
          {t("goToSignIn")}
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
        <p className="text-sm text-pretty text-muted-foreground">
          {t("subtitle")}
        </p>
      </div>

      {formError && (
        <Alert id={FORM_ERROR_ID} variant="destructive">
          <AlertDescription>{formError}</AlertDescription>
        </Alert>
      )}

      <form onSubmit={onSubmit} className="space-y-4" noValidate>
        <div className="space-y-2">
          <Label htmlFor="password">{t("password")}</Label>
          <Input
            id="password"
            type="password"
            autoComplete="new-password"
            autoFocus
            aria-invalid={Boolean(form.formState.errors.password)}
            // The rule, then what is wrong with this attempt at it — the same
            // pairing as the registration form.
            aria-describedby={describedBy(
              "password-hint",
              form.formState.errors.password && "password-error",
              formError && refused === "password" && FORM_ERROR_ID,
            )}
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
    </div>
  );
}
