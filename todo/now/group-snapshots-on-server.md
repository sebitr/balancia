# Keep earlier versions of every group on the server, and make a copy from any of them

Branch: `feat/group-snapshots-on-server`

Step 3 of `docs/design/group-snapshots.md` (§6): the `group_snapshots` table,
the nightly sweep and take, the tiers (a day for 30 days, a month for 12, in
the group's own timezone), S1–S7, the request to members still in the group,
and the administrator's switch.

The umbrella item this was filed under, kept here while its steps land: _Put
a whole group back to how it was on an earlier day, as a new copy beside it._
Kept one a day for 30 days and one a month for 12 months on this server, for
every group; in the owner's cloud backup also one a year, kept indefinitely. A
restore makes a copy and never overwrites what other members added since. The
owner answered the brief's thirteen questions on 2026-12-14, each the
recommended way (§10). Four pull requests, in the order of its §6; the first
is `todo/next/cloud-backup-import-into-new-group.md`, picked up rather than
filed again.
