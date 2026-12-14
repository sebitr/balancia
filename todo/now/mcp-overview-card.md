# Show an assistant's list of groups as a card per group, and tell the model the cards exist

Branch: `feat/mcp-overview-card`

See: `src/app/mcp/apps/groups-overview-view.ts`, `src/app/mcp/read-tools.ts`, `docs/ai-agents.md`

Asked "show my balances" and then "isn't there an HTML card?", Claude answered with `balancia_list_groups`, which linked no view, said the connector only returns data, and drew a card of its own. This adds a third MCP Apps view, `ui://balancia/groups-overview.html`, linked from `balancia_list_groups`: a card per group with its tile, a pill in the home screen's words, the balance signed and in its tone, and whom it would settle with (or, settled, its expenses and what it spent). `balancia_list_groups` gains the fields it draws from (icon, settle-with, expense count, total spent), read off rows the overview already loads. The descriptions of `balancia_list_groups` and `balancia_get_group`, and one line of the server's instructions, now say the results are shown as cards where the app draws views.

Not yet seen in a real host, like the other two views.
