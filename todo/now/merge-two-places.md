# Merge somebody into an existing guest when they accept an invite — `briefs/entry-friction.md` idea 7's second half. Match on name, ask, never merge silently: merging two people's balances by mistake is unrecoverable in a way nothing else in this app is

Branch: `docs/merge-two-places`

See: `docs/design/people-across-groups.md` (§10, board F)

Widened 2026-12-14, after #540's four steps shipped: not only when an invite
is accepted, but any time one person has two places in one group (a guest
place and their account's). The rules are §10's, and two of them replace this
heading's first idea: a merge is never proposed by a matching name, and it
needs the account holder's press, and an owner's too only when the merge
has a conflict (a shared expense or a payment between the two places). What makes it safe is that
nobody else's balance moves by a cent, which the server checks before it
writes, and that a record of the merge lets Undo put it back for 30 days.

The branch above holds the brief and the boards. Building it is
`feat/merge-two-places`, which moves this line to its own name.
