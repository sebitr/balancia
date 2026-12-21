# Decide how an assistant allowed to write to every group is kept from being steered from one group into another

Merged: 2026-12-14 in #556

A connection that may write to every group the account is in can read text a member typed in one group and be talked into a change in another. No single check refuses it, because every step is permitted for the account.

This branch makes the person, not the model, confirm each change where the client can ask them: before an expense is added or changed, a repayment recorded or an entry deleted, a 2026-07-28 client that declares form elicitation is answered `input_required` with a question the server wrote from what it resolved, and only the call that comes back with the person's yes and a sealed, single-use `requestState` for that exact change writes (`src/app/mcp/confirm.ts`, `docs/ai-agents.md`).

Decided on 2026-12-14: a client that cannot ask — every 2025-era client, and any that does not declare elicitation — keeps writing as before, with the client's own approval prompt as the only confirmation. No shipping client is yet confirmed to send form elicitation in the 2026-07-28 request, and refusing would stop writing for nearly everyone. The stricter choices (tie such a connection's changes to one group, or refuse a change to another group for a while after a group has been read) are a change to `confirmationRoute` alone, and are to be revisited in `todo/next/mcp-confirmation-fallback.md`. `balancia_restore_entry` is not confirmed: it puts back what was there and is the way out of a mistake.
