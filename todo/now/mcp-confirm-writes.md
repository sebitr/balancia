# Decide how an assistant allowed to write to every group is kept from being steered from one group into another

Branch: `feat/mcp-confirm-writes`

A connection that may write to every group the account is in can read text a member typed in one group and be talked into a change in another. No single check refuses it, because every step is permitted for the account.

This branch makes the person, not the model, confirm each change where the client can ask them: before an expense is added or changed, a repayment recorded or an entry deleted, a 2026-07-28 client that declares form elicitation is answered `input_required` with a question the server wrote from what it resolved, and only the call that comes back with the person's yes and a sealed, single-use `requestState` for that exact change writes (`src/app/mcp/confirm.ts`, `docs/ai-agents.md`).

Still the owner's call: what happens when the client cannot ask — every 2025-era client, and any that does not declare elicitation. Today's behaviour is kept unchanged (written, with the client's own approval prompt as the only confirmation). The two stricter choices on the table were to tie such a connection's changes to one group, or to refuse a change to any other group for a while after a group has been read; either is a change to `confirmationRoute` alone.
