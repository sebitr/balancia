import { AuthShell } from "@/components/auth/auth-shell";

/**
 * The pages a mailed link opens on before it does anything.
 *
 * They look like the sign-in screens and are not among them, for one reason:
 * the `(auth)` layout loads the page counter from another host, and the reader
 * here is holding somebody's link and may have nothing to do with Balancia.
 * This layout asks nothing of any server but this one.
 */
export default function MailedLinkLayout({ children }: LayoutProps<"/">) {
  return <AuthShell>{children}</AuthShell>;
}
