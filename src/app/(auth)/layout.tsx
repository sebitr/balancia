import { UmamiScript } from "@/components/analytics/umami-script";
import { AuthShell } from "@/components/auth/auth-shell";
import { DeviceSignedOut } from "@/components/offline/device-handover";
import { AreaMessages } from "@/i18n/area-messages";

/** The sign-in and password screens, on the shell they share: `AuthShell`. */
export default function AuthLayout({ children }: LayoutProps<"/">) {
  // The sign-in form's server errors and the password screens' copy, which
  // no other page asks for.
  return (
    <AreaMessages area="auth">
      {/* Covers /sign-in, the two password-recovery screens, and
          /register/password and /register/done. Two of those carry a group
          identifier in the query string, which is why the tracker is mounted
          with `data-exclude-search`; see the component. */}
      <UmamiScript />
      <DeviceSignedOut />
      <AuthShell>{children}</AuthShell>
    </AreaMessages>
  );
}
