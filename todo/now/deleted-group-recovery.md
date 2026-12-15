# Bring back a group its owner deleted, as a new group, for 30 days

Branch: `feat/deleted-group-recovery`

Step 4, the last, of `docs/design/group-snapshots.md` (§6): a group deleted by
its owner keeps the earlier versions this server had of it for 30 days, held
by the account that deleted it, with a final one taken as it goes (§4.9,
question 8). Settings → Data → Deleted groups lists them (T1), and any version
can be restored as a new group through the same sheet and the same restorer
as step 3 (T2). Receipts go at once, as before (question 7). A group that goes
with a closing account keeps nothing, and an account that closes takes what
it holds with it.
