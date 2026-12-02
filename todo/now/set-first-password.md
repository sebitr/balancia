# Let an account with no password set its first one from Settings (#469)

Branch: `fix/set-first-password`

"Set one" on the Sign-in & Security screen linked to `/forgot-password`, which
sends a signed-in reader to the dashboard, so a passkey-only account could never
add a password. It now opens a one-field form behind `setFirstPasswordAction`.
