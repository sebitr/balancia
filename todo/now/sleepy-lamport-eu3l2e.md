# Five faults that stop an install, lose a backup or tie up the server

Branch: `claude/sleepy-lamport-eu3l2e`

- The two-command install left the payment logo directory unreadable to the
  container, so the app never started.
- The restore drill opened the cloud backup credentials in the restored
  database and wrote to people's real accounts.
- `scripts/backup.sh` dumped the unused bundled database when `DATABASE_URL`
  named another one, and reported success.
- An import with many people of the same name took minutes to read.
- Every route kept up to 26 MB of a request body before anything was checked.
