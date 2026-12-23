import { redirect } from "next/navigation";
import {
  confirmAddressMetadata,
  ConfirmNewAccount,
} from "@/components/auth/confirm-address";
import { readMailedLinkCookie } from "@/modules/auth/cookies";
import { PROBLEMS, VERIFY_EMAIL_PATH } from "@/modules/auth/mailed-link";
import { readAddressLink } from "@/modules/auth/service";

export const generateMetadata = confirmAddressMetadata;

/**
 * Where a new account's confirmation link lands in any browser but the one that
 * registered. Drawing it spends nothing; its form posts to `/verify-email`,
 * which sends the reader back here with a `problem` when it was refused.
 *
 * Reached without a live link — reloaded after the hour, or typed — it goes
 * back to that route, which has the words for a link that is no good.
 */
export default async function VerifyEmailConfirmPage({
  searchParams,
}: PageProps<"/verify-email/confirm">) {
  const token = (await readMailedLinkCookie()) ?? "";
  const link = await readAddressLink(token, "email_verification");
  if (!link) redirect(VERIFY_EMAIL_PATH);

  const { problem } = await searchParams;
  return (
    <ConfirmNewAccount
      address={link.address}
      token={token}
      problem={PROBLEMS.find((known) => known === problem) ?? null}
    />
  );
}
