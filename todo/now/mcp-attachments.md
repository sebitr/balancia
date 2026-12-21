# Let an assistant attach a receipt to an expense

Branch: `feat/mcp-attachments`

See: `src/app/mcp/receipt-tools.ts`, `src/app/mcp/upload-token.ts`, `docs/ai-agents.md`

An assistant could read an expense's receipts but never add one: the tools took no file, and a tool call is too small to carry a PDF. `balancia_attach_receipt` now takes a small file inline (base64) or, after the person has said yes, hands out a single-use signed address at `/mcp/upload/<token>` for the assistant to send the file to; `balancia_remove_receipt` takes one off. `balancia_get_expense` lists receipt ids so one can be named.

Not seen against a real assistant yet: whether Claude's chat sandbox can reach the address is the open question, and the inline form is the fallback if it cannot.
