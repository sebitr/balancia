# Keep a cloud backup a day for a month, a month for a year and a year for good, on top of the newest few

Branch: `feat/cloud-backup-tiered-retention`

Step 2 of `docs/design/group-snapshots.md` (§4.2, frames U1 and U2): a
destination chooses between the count it has today and tiers, new ones start
tiered, and turning tiers off says how many files the count would delete.
