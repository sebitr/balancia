# Let an operator turn off client metadata documents for assistants on a server with no outbound HTTPS

Branch: `feat/agent-client-metadata-switch`

`AGENT_CLIENT_METADATA_DOCUMENTS`, on by default. Off, the discovery document
says it is not supported, an address as `client_id` is refused as an unknown
client without being fetched, and registration carries on.
