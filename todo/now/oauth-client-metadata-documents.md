# Assistants can connect by their metadata document, and the consent screen names the host Balancia checked

Branch: `feat/oauth-client-metadata-documents`

MCP 2026-07-28 prefers Client ID Metadata Documents to registration: the
`client_id` is an HTTPS address serving the application's name and redirect
addresses. Balancia now accepts them (fetched through the outbound guard it now
shares with cloud backup, cached by `Cache-Control`), keeps RFC 7591
registration, and shows the document's host on the consent screen and in
Settings → AI assistants.
