# Putting a group back to an earlier day: design brief

Status: **brief, answered, not drawn, not built.** Raised 2026-12-14 by the owner while
settling the merge of two places in one group
([people-across-groups.md](people-across-groups.md) §10, rule 6): a merge can be
undone for 30 days from its own record, and a whole group should be
recoverable after _any_ mistake, not only a merge. Item:
`todo/now/group-snapshots-on-server.md`. The owner answered all thirteen questions in
§10 on 2026-12-14, each the recommended way, so every choice below stands as
written, with what it costs beside it.

## 1. The problem, in the reader's words

"Somebody deleted half the ski trip by mistake last week, and then we kept
adding to it. I want the trip as it was on Sunday night, and I don't want to
lose what Chloe added since."

And the quieter one: "Every January I'd like to be able to look at the flat as
it stood at the end of the year, even if we've long since settled up."

## 2. How it works today

Read the code before drawing anything; each of these is deliberate.

- **Export is one group as JSON, and lossless as a record**
  (`buildGroupExport`, `src/modules/exports/service.ts`). Everything is read
  through the services the screens use, so an export cannot disagree with what
  was shown. Adding a field is free; changing one is an `exportVersion` bump.
- **Restoring that JSON is lossy.** It goes through the import screen into a
  group you created first, up to 1 MB (about nine hundred entries), and
  `docs/data-migration.md` lists what does not come back: recurring expenses,
  converted amounts, receipts, and people as accounts (they are re-matched by
  name in a preview). That is fine for leaving Balancia; it is not "a clean
  copy of the group".
- **Cloud backup writes one file per owner, not per group**
  (`src/modules/backup/bundle.ts`): every group the account owns, as a list of
  exports, gzipped and encrypted to the owner's `age1…` key. The server cannot
  open it. Restoring decrypts it in the browser and offers each group as JSON
  to download and import by hand (`todo/next/cloud-backup-import-into-new-group.md`).
- **Cloud retention is a count** (`selectExpired`, `src/modules/backup/naming.ts`):
  this destination's own files, by name, beyond the newest `keep_last` (1–100,
  default 10) are deleted after the new one is written. A night with no change
  writes nothing, and an unchanged group is still rewritten once a week
  (`src/modules/backup/schedule.ts`).
- **Deleting a group is a hard delete** (`deleteGroup`,
  `src/modules/groups/service.ts`): the rows cascade and the receipt files are
  removed after the commit. Today it is the one mistake nothing can undo.
- **Deleting an entry is soft** (`deleted_at` on expenses and settlements), and
  can already be put back one entry at a time, which is also why most receipts
  outlive the entry they belong to.
- **Closing an account keeps the history under the names it was written
  against** (`deleteAccount`, `src/modules/auth/service.ts`): the account
  cascades away, `participants.user_id` goes null, the name stays. An owned
  group passes to the longest-standing member; a group left with nobody, and no
  live guest link, is deleted with the account.
- **The operator's backup** (`scripts/backup.sh`, `docs/backup-and-restore.md`)
  is the whole installation, kept as long as the operator chooses. It is not
  something a group owner can reach.

## 3. Rules every part keeps

1. **A restore never overwrites what others did since.** It makes something
   new beside the group; the group as it is now stays exactly as it is (§4.3).
2. **What leaves the server is encrypted to the owner, and nothing else does.**
   The four backup rules in `AGENTS.md` hold unchanged for every file written
   to a cloud: the private key never reaches the server, `rclone-config.ts` is
   the only place an option is named, deletion is as narrow as a name, and a
   run never throws at the queue.
3. **What stays on the server is not called a backup.** A copy the server can
   read cannot protect against losing the server or against its operator, and
   no screen or document may suggest it does. "Backup" stays the word for the
   cloud copy.
4. **Retention never deletes more than the count does today.** Every tiered
   rule keeps a superset of "the newest `keep_last`", so turning tiers on can
   only keep more files, never fewer (§4.2).
5. **Nobody is put into a group by a restore without pressing a button**
   (people-across-groups.md §3, rule 1). The copy is the restorer's; everyone
   else is asked.
6. **Nothing a person erased lives on longer on this server than the tiers
   say**, and the server can reach into every copy it holds (§4.9).
7. The money colours, the type scale, 16px fields on a phone, and "a control
   that flicks back says it for itself" in `AGENTS.md` all apply.

## 4. Decisions, with their trade-offs

### 4.1 Where snapshots live: both, with different jobs

| Option                                                        | Gives                                                                                                                                                                  | Costs                                                                                                                                                                                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **On this server**, per group                                 | Works for every group with no setup, which is nearly all of them. Restorable in one press, because the server can read it. Can be scrubbed when somebody is forgotten. | The server holds a readable copy: no protection against losing the server or against its operator, so it is a _recovery_ feature, not a backup. Storage the operator pays for. Indefinite yearly copies are hard to justify here (§4.9). |
| **In the owner's cloud**, by adding tiers to backup retention | Survives the server. Unreadable by anyone but the owner. Yearly copies kept indefinitely cost the operator nothing and are the owner's own record, like a download.    | Only for owners who set up backup. Restoring needs the recovery key, pasted in the browser. One file holds all the owner's groups, so the tiers are per destination, not per group. The server cannot scrub it.                          |
| **Both** (chosen)                                             | The server's copies answer "undo last week"; the cloud's answer "the server is gone" and "the flat at the end of 2025".                                                | Two retention rules to explain. Mitigated by one format and one restorer (§4.5): a snapshot from either place becomes a new group by the same code.                                                                                      |

So: **daily for 30 days and monthly for 12 on the server, for every group;
daily, monthly and yearly in the cloud, for owners who back up.** Whether the
server should also keep yearly copies was question 1, answered no:
an indefinite, readable copy of every group, including entries people deleted,
is a retention period no privacy notice can defend by default, and the
cloud already gives the owner who wants one an indefinite copy that only they
can read.

### 4.2 The tiers, and how they are chosen

The tiers name **days, not files**: "the group as it stood at the end of 3
March" is the newest snapshot taken at or before the end of that day, in the
group's own timezone (`groups.timezone`). A snapshot is written only when the
group has changed since the last one, so a quiet group has a handful and a
busy one at most about forty-two on the server (30 + 12).

Which to keep is one pure function, tested without a database, beside
`selectExpired`:

- the newest, always;
- for each of the last 30 days, the newest taken at or before that day's end;
- for each of the last 12 months, the newest at or before the month's end;
- in the cloud, for every year, the newest at or before the year's end;
- in the cloud, also the newest `keep_last`, as today (rule 4).

Everything else of this group's (or, in the cloud, this destination's own,
by name and tag) is deleted, after the new one is written. In the cloud this
changes only _which_ of `parseBundle`'s own-tagged files are selected; legacy
files still need the run history to prove they are this destination's, and
receipts are still never touched.

**Cloud destinations:** a new column says count or tiered. New destinations
are tiered; an existing one keeps its count and is offered the switch on its
card (question 10, answered so). Turning tiers **on** deletes nothing, so the switch saves
in silence. Turning them **off** would delete the older months at the next
run, so that direction asks first, naming how many files go.

Weekly destinations keep whatever days they have; the daily tier simply has
fewer files. The weekly rewrite of an unchanged group (`REWRITE_UNCHANGED_AFTER_MS`)
already guarantees a file at least every seven days.

### 4.3 What a restore does: a new group beside the current one

**A restore makes a copy**, named "Ski trip (3 March)", owned by
the person who restored it. The current group is not touched, except for one
line in its activity ("Ada made a copy of this group as it was on 3 March").

| Option                   | For                                                                                                         | Against                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Copy beside** (chosen) | Nobody loses anything. Needs nobody's consent but the restorer's. Can be done twice, compared, thrown away. | Two groups for a while; the owner copies across by hand what was added since, then archives one. Account holders have to accept a place in the copy (§4.4).                                                                                                                                                                                                                                                                                                                                        |
| **Overwrite in place**   | One group, same link, same people.                                                                          | Destroys everything every member did since, so it needs every member's consent, or at least the owner's plus a notice and a snapshot of "now" first. It also breaks what points at ids: notifications, activity, an assistant's cached entry ids, and offline phones (`docs/offline.md`) whose queued edits name entries that no longer exist or, worse, an id reused for a different row. Restored rows would need fresh ids and every pointer rewritten, which is the copy's work plus a delete. |

Overwrite is not in this plan, and the owner ruled it out for good
(question 4): a restore is always a copy.

What the copy gets:

- **New ids for everything.** The original still exists; the copy's rows are
  new rows, remapped inside the restore.
- **Recurring expenses, paused.** Otherwise the rent is charged twice a month,
  once in each group. The copy says how many are paused.
- **Converted amounts and rates exactly as stored**, not recomputed: a copy
  restored a year later must show the same francs it showed that day.
- **People as places without accounts**, except the restorer's own (§4.4).
- **No guest links, no group link** (§4.7). The owner makes new ones.
- **Receipts that still exist on this server** (§4.6).

### 4.4 Who can restore

**The group's owner, and nobody else.** Members can already export everything,
and still can; making a new group from the old one and inviting everybody into
it is the owner's kind of act, as letting people in is
(`MEMBER_PERMISSIONS`, `src/lib/security/authorization.ts`).

Members may _see_ the list and look at a past day, read-only (question 13).
They can see everything that happened anyway, through the entries and the
activity.

Not a guest. Not an assistant over MCP: a restore is not offered as a tool.
It creates a group and asks people to join it, which is a decision for the
person, made on the S3 sheet where they can see what comes back.

After the restore, the copy holds the restorer's own place linked to their
account (it is their press). Every other place that belonged to an account
**still in the current group** is sent the C3 kind of request
(people-across-groups.md §4 C): "Ada made a copy of Ski trip as on 3 March.
Take your place as Ben?" with **Accept** and **Not me**. Accounts no longer in
the group, and guests, are names until the owner invites them.

From the cloud, only the person holding the recovery key can open the file,
which is the owner who set up the destination.

### 4.5 What a snapshot holds: one format, the export's, made complete

One format for Export, cloud backup and server snapshots, so there is still
only one thing to trust. `GroupExport` gains, **additively** (the comment on
`buildGroupExport` says adding fields needs no version bump), what a faithful
restore needs and does not have today:

| In a snapshot                                        | Today's export | Comes back in the copy                                                   |
| ---------------------------------------------------- | -------------- | ------------------------------------------------------------------------ |
| Group name, currency mode, base currency, timezone   | Yes            | Yes                                                                      |
| Places, with role and whether removed                | Partly         | Yes, as names; restorer's own linked                                     |
| Expenses, repayments, payers, shares, direction      | Yes            | Yes                                                                      |
| Split inputs (so editing later gives the same split) | **No**         | Yes                                                                      |
| Converted amounts and rates                          | Yes            | Yes (the import drops them today)                                        |
| Categories                                           | Yes            | Yes                                                                      |
| Recurring expenses and how far they have run         | Yes            | Yes, paused                                                              |
| Receipts' metadata (name, type, size, which entry)   | Count only     | File re-attached if it still exists                                      |
| Deleted entries still in the trash                   | No             | No: a snapshot is what was showing that day                              |
| Activity, notifications, reminders                   | No             | No; the copy's activity starts with the restore                          |
| Guest links, guest sessions, the group link          | No             | No (§4.7)                                                                |
| Assistant grants, mutes, offline client keys         | No             | No                                                                       |
| Import fingerprints                                  | No             | No (re-importing the same Splitwise file into the copy is not protected) |

The restorer reads one `GroupExport` and writes a new group directly, on the
server, in one transaction, as a job: not through the import screen, so
without its 1 MB ceiling and its name-matching preview. That restorer is the
same code for a server snapshot and for a group taken out of a decrypted cloud
backup, which is what `todo/next/cloud-backup-import-into-new-group.md` asks
for. In the cloud case the browser decrypts and posts the one group's JSON;
the key stays in the browser, and the server receives only the data it is
about to hold anyway, as with an import.

**Server snapshots leave out e-mail addresses** (question 9, answered so). A restore needs
names, not addresses; an owner re-enters an address when they invite somebody
into the copy. It is the field most likely to be asked to be forgotten, and the
cloud copy, which is the owner's own, keeps it as Export does.

### 4.6 Receipts

**Server snapshots never copy a receipt file.** They list each receipt by its
attachment, and a restore copies the file into the copy (a new object; storage
keys are unique) **if it is still on this server**, and says how many could
not come back. Because deleting an entry is soft, that is nearly all of them;
the ones lost are receipts removed from an entry by hand and every receipt of
a deleted group.

The alternative, turned down (question 7), was to keep a removed receipt's file while any
daily-tier snapshot lists it, so 30 days. It closes the gap for the window
where mistakes are noticed, at the price of a reference count in the
maintenance sweep and storage the operator cannot see from the receipts
screen. Keeping files for the monthly tier is not recommended: a receipt is
often the largest thing a group holds.

**Cloud backups already hold receipts** when the owner asked, never deleted
by retention, and a restore from the cloud can attach them once
`todo/next/cloud-backup-restore-receipts.md` is built.

### 4.7 Guest links and the group link

A snapshot holds **no token, hashed or sealed**: no guest link, no guest
session, no group link. Bringing one back would let whoever held a link that
was revoked after that day into the copy, and a copy of a link that is still
live would make one bearer token open two groups. The copy starts with no
links; its People page offers "Send a link" on each name, as for any new
place.

### 4.8 Cost: size, and when it runs

**Size, measured 2026-12-14** on a scratch database: the seed's groups and
four generated ones (3–5 people, a mix of splits, a tenth with two payers,
some in a foreign currency, some repayments), with JSON shaped exactly like
`GroupExport`. About 0.8–0.9 KB of JSON an entry, gzipping 9–11 times, so
**about 81 bytes an entry gzipped**: `gzip ≈ 150 B + 81 B × entries`. Ids
are most of what is left after compression, so real descriptions, which repeat
more than generated ones, will come out a little smaller.

| Entries | One snapshot, gzipped | Changed every day (~42 kept) |
| ------: | --------------------: | ---------------------------: |
|     100 |                  9 KB |                      ~380 KB |
|     300 |                 27 KB |                      ~1.1 MB |
|     900 |                 67 KB |                      ~2.8 MB |
|   3,000 |                244 KB |                       ~10 MB |

A group untouched for a year holds one snapshot. A thousand 900-entry groups
all changed every day, the worst case, come to about 3 GB. For scale, the same
generated groups held 4 MB to 370 MB of receipts each: receipts are two to
three orders of magnitude bigger than the data, which is why snapshots never
copy them (§4.6). The scripts and the full table are kept with the session
notes, not in the repository.

The bytes go in the database (question 3); the other option is kept here for
the reasoning:

- **A table in the database** (chosen): a row per snapshot with the
  gzipped JSON, its hash and its size. Deleting a group or forgetting a person
  is a `DELETE` or an `UPDATE` in the same transaction, with no orphans; the
  operator's backup covers it with no change. Costs database size, and every
  operator's `pg_dump` carries the snapshots (already gzipped, so Postgres
  cannot shrink them).
- **The storage receipts use**: keeps the database small, but adds a sweep for
  orphans, the way receipts and avatars need one, and a scrub has to rewrite
  objects.

**When it runs.** Two pg-boss queues, shaped like the backup's:

- `snapshot.sweep`, hourly (`15 * * * *`), queues `snapshot.take` for each
  group whose local time has just passed 03:00 and that has changed since its
  newest snapshot, the same hourly-tick trick `recurring.generate` uses to hit
  every timezone. Archived groups do not change, so they cost nothing.
- `snapshot.take`, one job per group (singleton key: the group): build the
  export, hash it, write it if the hash differs, then prune by §4.2. It records
  its outcome and returns; it never throws at the queue.
- `snapshot.restore`, one job per restore, because a large group takes a few
  seconds; the screen shows it running and opens the copy when it is done.

The nightly cost is one Export per changed group. If that is too slow at
scale, a per-group "changed at" stamp written by the mutating services is the
cheap filter; the hash stays the truth.

The cloud's tiers cost only the owner's quota: about forty-five files plus one
a year, each the size of today's backup.

### 4.9 Closing an account, deleting a group, and being forgotten

- **Server snapshots hold nothing the live group did not hold that day**, less
  the addresses (§4.5), and no account id (the format says only whether a
  place had an account). Closing an account leaves the history under the names
  it was written against, live and in snapshots alike: that is the promise
  `deleteAccount` already makes.
- **A group that goes with a closing account** (nobody left, no live guest)
  takes its snapshots with it, at once. Nobody is left to restore it, and the
  person asked to leave.
- **A group deleted by its owner** keeps its server snapshots for 30 days,
  held by the account that deleted it, under Settings → Data → "Deleted
  groups", with "Restore as a new group"; then they are deleted (question 8).
  Its receipt files are deleted at once, as today (question 7). This is the one mistake that today cannot be undone.
- **Erasing a person.** Balancia has no "erase this person from the group"
  today; if one is built, it has to rewrite every server snapshot of that group
  the same way, by place id. The server can, because it reads them, and the
  tiers bound how far back it has to reach: 13 months, which is the other
  reason not to keep yearly copies here.
- **The cloud is the owner's.** The server cannot read or rewrite it, and
  closing an account deliberately does not delete what is there
  (`src/lib/db/schema/backup.ts`). A yearly copy kept indefinitely is the
  owner's own record, like a file they downloaded, and erasing somebody from it
  is theirs to do. `docs/cloud-backup.md` and the privacy wording have to say
  that plainly, since the owner is now keeping other people's history for
  years.
- **The operator's backup** holds the snapshots table like any other, for as
  long as the operator keeps it. `docs/backup-and-restore.md` says so.

## 5. Screens to draw

At 390 and 1280, light and dark, French and English. Start from
`design-system/src/pages/patterns/` before inventing anything. The word on
screen is "Earlier versions" (question 11); "Backup" stays the cloud's.

**S. In the group.** S1 group settings → Data gains "Earlier versions": a list
under "Last 30 days", "Each month" (and, from the cloud, "Each year"), one row
per day with the date, the number of entries and who last changed something;
a quiet stretch reads as one row ("No changes 4–11 March"). S2 a day, read-only:
the entries and balances as they were, with a banner "Ski trip as on 3 March"
and **Make a copy**. S3 the confirmation sheet: the copy's name (editable),
what comes back, what does not (recurring paused, "2 of 14 receipts are no
longer on this server", no links), and who will be asked to join. S4 the copy,
open, with a banner "Copy of Ski trip as on 3 March · 3 people asked to join".
S5 the request another member gets (the C3 pattern). S6 the original group's
activity line. S7 the empty state: "The first earlier version is kept tonight."

**T. Deleted groups.** T1 Settings → Data → Deleted groups, each with the days
left. T2 the same S3 sheet from there.

**U. Cloud backup card.** U1 under _Manage_, "Keep" becomes a choice between a
number and "Every day for a month, every month for a year, every year". U2
turning tiers off: the sheet naming how many files will be deleted. U3 the
restore screen's "Restore as a new group" on each group found in the file.

## 6. Order of work (one pull request each)

1. `snapshot-restorer`: extend `GroupExport` with
   §4.5's missing fields; a restorer that makes a new group from one export,
   on the server, as a job; wire it to the cloud restore screen (U3). This is
   `todo/next/cloud-backup-import-into-new-group.md`, so pick that item up
   rather than filing a new one.
2. `cloud-backup-tiered-retention`: the pure selection function and its tests
   (every tiered keep set contains the count's), the column, U1 and U2,
   `docs/cloud-backup.md`.
3. `group-snapshots-on-server`: the table, the three queues, S1–S7, the
   request to members.
4. `deleted-group-recovery`: T1–T2, and `deleteGroup` keeping the snapshots
   for 30 days.

Steps 1 and 2 are independent of each other; 3 needs 1; 4 needs 3.

## 7. What not to do

- Do not write a second format for snapshots. A change to `GroupExport` is a
  change to all three; add fields, do not move them.
- Do not overwrite a group from a snapshot, and do not merge a snapshot into a
  group entry by entry. That is a sync engine, not a recovery.
- Do not call a server snapshot a backup, and do not send one to a cloud.
- Do not let retention select a cloud file by anything but its parsed name and
  this destination's tag, and do not let any tier keep fewer than `keep_last`.
- Do not restore a link, a session or any token.
- Do not link anyone but the restorer to a place in the copy without their
  press.
- Do not keep receipt files alive for the monthly or yearly tier.

## 8. Docs to change with each step

`docs/data-migration.md` (what comes back, and the 1 MB ceiling not applying
to a restore) in step 1. `docs/cloud-backup.md` (retention, and the owner's
responsibility for yearly copies) in step 2. `docs/faq.md`, `SECURITY.md`
(what the server keeps, and for how long), `docs/backup-and-restore.md` (the
operator's dump now carries snapshots) and `docs/architecture.md` (the domain
model and the decision table) in step 3. Whatever privacy wording the instance
shows gains the server's retention in step 3.

## 9. Relation to other plans

- **Merge undo** (people-across-groups.md §10, rule 6) stays its own record for
  30 days: it puts back exactly one merge and keeps everything after it. A
  snapshot copy is the coarse tool for everything else.
- **Cloud backup restore** (`todo/next/cloud-backup-import-into-new-group.md`,
  `cloud-backup-restore-receipts.md`) is step 1 and its follow-up.
- **Operator backup** is untouched, and stays the only thing that brings back a
  whole server.

## 10. Questions for the owner, and the answers

**Answered by the owner on 2026-12-14: the first way for every question.**
Server copies are daily for 30 days and monthly for 12, kept in the database,
for every group, with an administrator's switch; yearly copies live only in the
cloud. A restore is always a copy, never an overwrite. Where anything above
still reads as a choice, this section wins.

Each was written the recommended way first.

1. **Yearly snapshots on the server:** no, the cloud only — or yes, kept
   indefinitely — or yes, for a fixed number of years.
2. **Server snapshots for every group:** on by default, with a switch the
   administrator can turn off (Administration, or a setting in the six files)
   — or something each owner turns on per group.
3. **Where the server's bytes go:** a database table — or the storage receipts
   use.
4. **Overwrite:** never; restore is always a copy — or later, as "replace the
   original with this copy", with every member told.
5. **Joining the copy:** account holders still in the group get a request
   (Accept / Not me) — or the copy is the owner's alone and everyone re-joins
   through a new link.
6. **The original after a restore:** left as it is, with an activity line —
   or the confirmation offers to archive it.
7. **Receipts removed since the snapshot:** gone; the restore says how many —
   or their files are kept 30 days while a daily snapshot lists them.
8. **Deleted groups:** recoverable for 30 days from their snapshots, by the
   account that deleted them — or deletion stays final.
9. **E-mail addresses in server snapshots:** left out — or kept, so invites
   into the copy are one press.
10. **Existing cloud destinations:** keep their count and are offered tiers —
    or all move to tiers at once (it deletes nothing, rule 4, but uses more of
    their quota).
11. **The word on screen:** "Earlier versions" — or "Snapshots", "Restore
    points", "History".
12. **Where a day ends:** in the group's timezone — or the server's.
13. **Members:** may look at an earlier day read-only, and only the owner
    restores — or the whole feature is the owner's alone.
