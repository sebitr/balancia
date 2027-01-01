# Sign in through your own identity provider (OIDC), such as Authentik or Keycloak

See: `docs/self-hosting.md`

Found by comparing with other self-hosted splitters on 2027-01-01: the only
outside provider today is Sign in with Apple, and SplitPro added OIDC after a
request (oss-apps/split-pro#148). The part to settle first is how a provider's
account is matched to an existing one, since matching on an unverified email
address hands the account to whoever registers it at the provider.
