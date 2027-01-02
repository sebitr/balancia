import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { SettingsScreen } from "@/components/settings/settings-screen";
import { PasskeysCard } from "@/components/settings/passkeys-card";
import { ApiTokensCard } from "@/components/settings/api-tokens-card";
import { FallbacksCard } from "@/components/settings/fallbacks-card";
import { getEnv } from "@/lib/env";
import { getCurrentUser } from "@/lib/security/actor";
import {
  getLinkedAppleIdentity,
  getLinkedOidcIdentity,
  hasPassword,
} from "@/modules/auth/service";
import { listGroupsForUser } from "@/modules/groups/service";
import { listApiTokens } from "@/modules/api-tokens/service";
import { serializeApiToken } from "@/modules/api-tokens/serialize";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("userSettings");
  return { title: t("security") };
}

/**
 * What the Apple or single sign-on round trip may redirect back with. An allowlist, for the same
 * reason as on the sign-in page: `?error=` is as easy to type as to be sent.
 */
const LINK_ERROR_CODES = new Set([
  "appleFailed",
  "appleAlreadyLinked",
  "appleLinkedElsewhere",
  "oidcFailed",
  "oidcAlreadyLinked",
  "oidcLinkedElsewhere",
  "generic",
]);

export default async function SecuritySettingsPage({
  searchParams,
}: PageProps<"/settings/security">) {
  const user = await getCurrentUser();
  if (!user) return null;

  const env = getEnv();
  const t = await getTranslations("userSettings");
  const tApple = await getTranslations("appleAccount");
  const tSso = await getTranslations("ssoAccount");

  const { error, linked: justLinked } = await searchParams;
  const code = typeof error === "string" ? error : undefined;
  let linkError: string | null = null;
  if (code && LINK_ERROR_CODES.has(code)) {
    const tErrors = await getTranslations("serverErrors");
    const key = code as Parameters<typeof tErrors.has>[0];
    linkError = tErrors.has(key) ? tErrors(key) : tErrors("generic");
  }

  const [password, apple, sso, apiTokens, userGroups] = await Promise.all([
    hasPassword(user.userId),
    env.appleSignInEnabled ? getLinkedAppleIdentity(user.userId) : null,
    getLinkedOidcIdentity(user.userId),
    listApiTokens(user.userId),
    listGroupsForUser(user.userId),
  ]);

  // WebAuthn refuses to run outside a secure context, and an operator who has
  // put Balancia on plain http has a configuration problem rather than a
  // browser one — so the screen says which, instead of offering a button that
  // fails silently.
  const isLocalhost =
    env.webAuthnRpId === "localhost" ||
    env.webAuthnRpId === "127.0.0.1" ||
    env.webAuthnRpId.endsWith(".localhost");
  const secureContext = env.appOrigin.startsWith("https://") || isLocalhost;

  return (
    <SettingsScreen
      title={t("security")}
      back={{ href: "/settings", label: t("backToSettings") }}
    >
      <p className="shrink-0 text-xs leading-relaxed text-pretty text-muted-foreground">
        {t("securityIntro")}
      </p>

      {!secureContext && (
        <Alert variant="destructive">
          <AlertDescription>
            {t.rich("securityInsecure", { code: () => <code>APP_URL</code> })}
          </AlertDescription>
        </Alert>
      )}

      {linkError && (
        <Alert variant="destructive">
          <AlertDescription>{linkError}</AlertDescription>
        </Alert>
      )}

      {justLinked === "apple" && !linkError && (
        <Alert>
          <AlertDescription>{tApple("linkedToast")}</AlertDescription>
        </Alert>
      )}

      {justLinked === "oidc" && !linkError && (
        <Alert>
          <AlertDescription>{tSso("linkedToast")}</AlertDescription>
        </Alert>
      )}

      <PasskeysCard
        relyingPartyId={env.webAuthnRpId}
        secureContext={secureContext}
        hasOtherWayIn={password || apple !== null || sso !== null}
      />

      {/* Beside the passkeys: both answer "what can get into this account",
          and a key is the one answer that is not a person at a keyboard. */}
      <ApiTokensCard
        tokens={apiTokens.map(serializeApiToken)}
        groups={userGroups.map((group) => ({
          id: group.id,
          name: group.name,
        }))}
      />

      <FallbacksCard
        hasPassword={password}
        appleEnabled={env.appleSignInEnabled}
        appleLinked={apple !== null}
        ssoName={env.oidcProviderName}
        ssoLinked={sso !== null}
      />
    </SettingsScreen>
  );
}
