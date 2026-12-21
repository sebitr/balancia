# Take a group out of an opened cloud backup straight into a new group, without downloading the file and uploading it again

Branch: `feat/snapshot-restorer`

Restore opens a backup in the browser and offers Download as JSON, then asks the person to create a group and use Import in its settings. The design draws an "Import into a new group" button. It needs a create-group step and a way to hand the decrypted JSON to the import screen without a second upload, and `docs/data-migration.md` says the import never creates a group, so that rule changes too.

Step 1 of `docs/design/group-snapshots.md` (§6): one restorer that makes a
new group from one export, wired first to this restore screen.
