# Decide what a connection to every group may do when its client cannot show a confirmation question

See: `docs/ai-agents.md`

A client that cannot show a form (every 2025-era client, and any 2026 one that does not declare form elicitation) writes without Balancia asking the person, as it always did. That was left as it is on 2026-12-14, because no shipping client is yet confirmed to send form elicitation in the 2026-07-28 request, and refusing would stop writing for nearly everyone. When Claude, ChatGPT or another major client is seen sending it, revisit whether such clients should be refused writes from an all-groups connection, or tied to one group. It is a one-line change in `confirmationRoute()` (`src/app/mcp/confirm.ts`).
