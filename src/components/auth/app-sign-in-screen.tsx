import { getTranslations } from "next-intl/server";
import { Smartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { APP_SIGN_IN_DECISION_PATH } from "@/modules/auth/app-paths";
import type { AppSignInRequest } from "@/modules/auth/app-sign-in";

/**
 * "Sign in to the Balancia app?", asked in the browser sheet over the app.
 *
 * It names the account by its address as well as its name, because the browser
 * may have been signed in already, as somebody else in the household. And it
 * asks even a moment after signing in: see `modules/auth/app-sign-in.ts` for
 * what would otherwise go unasked.
 *
 * A plain HTML form with no script, like the consent screen for an AI agent,
 * so the answer is an ordinary POST that a page can follow to a custom scheme.
 */
export async function AppSignInScreen({
  request,
  account,
}: {
  request: AppSignInRequest;
  account: { userId: string; name: string; email: string };
}) {
  const t = await getTranslations("appSignIn");

  return (
    <form
      method="post"
      action={APP_SIGN_IN_DECISION_PATH}
      className="space-y-5"
      autoComplete="off"
    >
      <input type="hidden" name="challenge" value={request.challenge} />
      <input type="hidden" name="state" value={request.state} />
      <input type="hidden" name="account" value={account.userId} />

      <header className="space-y-2">
        <span
          aria-hidden="true"
          className="flex size-10 items-center justify-center rounded-xl bg-wash-3"
        >
          <Smartphone className="size-5" strokeWidth={1.9} />
        </span>
        <h1 className="font-heading text-xl font-semibold text-balance">
          {t("title")}
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">{t("lead")}</p>
      </header>

      <div className="space-y-0.5 rounded-xl bg-card p-3.5 text-card-foreground ring-1 ring-foreground/10">
        <p className="text-sm font-medium break-words">{account.name}</p>
        <p className="text-sm break-words text-muted-foreground">
          {account.email}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <Button
          type="submit"
          name="decision"
          value="allow"
          size="lg"
          className="w-full rounded-xl"
        >
          {t("allow")}
        </Button>
        <Button
          type="submit"
          name="decision"
          value="deny"
          variant="ghost"
          size="lg"
          className="w-full rounded-xl"
        >
          {t("deny")}
        </Button>
      </div>
    </form>
  );
}

/** An address the app would not have written, or a page left open too long. */
export async function AppSignInProblem() {
  const t = await getTranslations("appSignIn");
  return (
    <div className="space-y-4" role="alert">
      <h1 className="font-heading text-xl font-semibold text-balance">
        {t("problemTitle")}
      </h1>
      <p className="text-sm text-pretty text-muted-foreground">
        {t("problemBody")}
      </p>
    </div>
  );
}
