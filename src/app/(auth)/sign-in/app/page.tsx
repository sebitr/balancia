import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import {
  AppSignInProblem,
  AppSignInScreen,
} from "@/components/auth/app-sign-in-screen";
import { getCurrentUser } from "@/lib/security/actor";
import {
  appSignInAddress,
  parseAppSignInRequest,
} from "@/modules/auth/app-sign-in";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("appSignIn");
  return { title: t("metaTitle"), robots: { index: false, follow: false } };
}

/**
 * Where the iPhone app opens the browser to be signed in: see
 * `modules/auth/app-sign-in.ts` for the trip.
 *
 * Signed out, the person goes to the ordinary sign-in page and comes back.
 * Nothing is written here; the code is made when they press the button.
 */
export default async function AppSignInPage({
  searchParams,
}: PageProps<"/sign-in/app">) {
  const request = parseAppSignInRequest(await searchParams);
  if (!request) return <AppSignInProblem />;

  const user = await getCurrentUser();
  if (!user) {
    redirect(`/sign-in?next=${encodeURIComponent(appSignInAddress(request))}`);
  }

  return <AppSignInScreen request={request} account={user} />;
}
