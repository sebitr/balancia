import { KeySquare } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { OIDC_START_PATH } from "@/modules/auth/oidc-paths";

/**
 * "Sign in with <the operator's provider>".
 *
 * A plain anchor and not `next/link`, for the reason the Apple button is: the
 * href starts a ceremony, and a prefetch would start one nobody asked for.
 * Drawn as the other ways in are, since this provider is the operator's own
 * and brings no brand rules with it.
 */
export function SsoSignInButton({
  providerName,
  intent = "signIn",
  /** Where to go afterwards, when that is not the dashboard. */
  next,
}: {
  providerName: string;
  intent?: "signIn" | "signUp";
  next?: string;
}) {
  const t = useTranslations("auth.sso");
  const href = next
    ? `${OIDC_START_PATH}?next=${encodeURIComponent(next)}`
    : OIDC_START_PATH;

  return (
    <Button
      variant="outline"
      className="w-full min-w-0"
      render={<a href={href} />}
    >
      <KeySquare aria-hidden="true" />
      <span className="truncate">{t(intent, { provider: providerName })}</span>
    </Button>
  );
}
