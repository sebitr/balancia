# An assistant can search every group at once, see where you stand with one person, read recurring expenses and settle a group up

Merged: 2026-12-14 in #559

Four tools and three prompts on the remote MCP server, stacked on
`feat/mcp-confirm-writes`:

- `balancia_search_transactions` — the list's search across every group the
  connection can see (the pinned one only), newest first, cursor-paged, each row
  naming its group; twenty groups at most.
- `balancia_balance_with` — where the account stands with one person in every
  shared group, matched by account and never by name, per group and per currency
  and never totalled; guests without an account are left out and the answer says
  so.
- `balancia_list_recurring` — read only: description, amount, schedule, next
  date, paused. `balancia_get_expense` also lists its receipts' file names,
  types and sizes (never the file or an address).
- `balancia_settle_up` — records the group's own settle-up plan in one currency,
  the account's repayments by default and everybody's on request; one question
  listing every repayment, the plan worked out again under a lock, one
  transaction, one change of the hour's allowance.
- Prompts: who owes what across my groups, this month's spending in a group,
  settle up a group (write credentials only), with group-name completion.

Decided on 2026-12-14: a settle-up spends one change of the hour's allowance,
not one per repayment, and `everyone: true` follows the app's group roles, since
`docs/ai-agents.md` refuses a second permission system beside them. A settle-up
and a `balancia_record_repayment` for the same pair at the same moment are not
locked against each other: the plan is read again under a lock and the person
confirms what they see.
