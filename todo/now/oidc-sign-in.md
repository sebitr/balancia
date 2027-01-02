# Sign in through your own identity provider (OIDC), such as Authentik or Keycloak

Branch: `claude/oidc-sign-in`

Found by comparing with other self-hosted splitters on 2027-01-01: the only
outside provider today is Sign in with Apple, and SplitPro added OIDC after a
request (oss-apps/split-pro#148). A provider's account claims an existing one
by address only as Apple's does, when both sides verified it. Still to be done
by hand: a sign-in against a real Authentik and a real Keycloak.
