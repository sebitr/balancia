# Show a group's balances and a just-recorded entry as views in assistants that can draw them

Branch: `feat/mcp-apps`

The MCP Apps extension (`io.modelcontextprotocol/ui`) lets a tool name a `ui://` HTML resource that a host draws in a sandboxed frame beside the tool's result. This branch adds two: the group's balances and the repayments that would settle it, linked from `balancia_get_group`, and a card for what `balancia_add_expense` or `balancia_record_repayment` just wrote, with an Undo that asks the host to call `balancia_delete_entry` where the host can proxy tool calls (`src/app/mcp/apps/`, `docs/ai-agents.md`).

Still the owner's call: a 2025-era client is given the links, because this stateless server cannot see the capabilities it declared at `initialize`; a 2026 client only when it declares the extension. Withholding them from 2025 clients instead is one line in `hostDrawsViews`. The views have not been seen in a real host yet — only in a local harness that speaks the host's side of the bridge.
