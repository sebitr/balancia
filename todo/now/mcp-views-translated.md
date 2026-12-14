# Show an assistant's cards in the language of the conversation

Branch: `feat/mcp-views-translated`

See: `src/app/mcp/apps/messages.ts`, `docs/ai-agents.md`

The three MCP Apps views — the groups overview, the group balances and the entry card — were English whatever the host said its locale was; only their figures followed it. Every word in them now comes from `messages/`, the app's own keys wherever the app already says the same thing and a small `mcpViews` namespace where it does not, embedded per shipped language in the document and chosen from the host's locale (`fr-CH` → French, anything unshipped → English), again when the host changes it mid-conversation.

Stacked on `feat/mcp-overview-card` (#569). Not yet seen in a real host, like the views themselves.
