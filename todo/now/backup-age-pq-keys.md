# Take the post-quantum keys age-keygen makes from age 1.4

Branch: `fix/backup-age-pq-keys`

The docs send an owner who would rather not trust a key made by our JavaScript
to `age-keygen`, and from age 1.4 that makes a post-quantum pair by default:
`age1pq1…`, 1,959 characters, and `AGE-SECRET-KEY-PQ-1…`. The library,
`parseRecipient` and the restore screen already took both kinds, but
`saveRecoveryKeyAction` refused anything over 500 characters, so _Use a key I
already have_ answered "could not be saved". The limit is now
`MAX_RECIPIENT_LENGTH` in `age.ts`, shared by the parser and the action;
`restore.test.ts` reads `age-keygen`'s PQ identity whole and opens our files
with the real `age` for both kinds; `docs/cloud-backup.md` says which kind each
`age` makes and how to make a classic one (`age-keygen -pq=false`).
