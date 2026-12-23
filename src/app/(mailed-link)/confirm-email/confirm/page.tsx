import { redirect } from "next/navigation";
import {
  confirmAddressMetadata,
  ConfirmMove,
} from "@/components/auth/confirm-address";
import { readMailedLinkCookie } from "@/modules/auth/cookies";
import { CONFIRM_EMAIL_PATH } from "@/modules/auth/mailed-link";
import { readAddressLink } from "@/modules/auth/service";

export const generateMetadata = confirmAddressMetadata;

/**
 * Where a change of address lands in any browser not signed in to the account
 * that asked for it. The twin of `/verify-email/confirm`.
 */
export default async function ConfirmEmailConfirmPage() {
  const token = (await readMailedLinkCookie()) ?? "";
  const link = await readAddressLink(token, "email_change");
  if (!link) redirect(CONFIRM_EMAIL_PATH);

  return <ConfirmMove address={link.address} token={token} />;
}
