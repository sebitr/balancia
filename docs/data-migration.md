# Data migration

How to bring existing shared-expense history into Balancia — from your own
backup, or from another app.

## Restoring a Balancia backup

Group settings → **Export or import** → **JSON** produces the canonical file: integer
minor units, every payer and every share, exactly as stored. There are two
ways back in, and they do different things.

**Restore as a new group** — from a cloud backup, on the restore screen
(Settings → Data → Cloud backup → Restore a backup), each group in the backup
has the button. It makes a new group beside whatever is on the server, owned
by you, and brings the group back as it was: the copy's balances are the
original's, cent for cent, in every currency. It never writes into a group
that exists. See _Restoring as a new group_ below.

**Import into a group you made** — group settings → **Export or
import** → **Import data**. The import writes the file's
entries into whichever group you run it from; it does not create one, and it
never edits the group's name, currency mode or timezone. It is the way to fold
one group's entries into another, and it reads a file of up to 1 MB — about
nine hundred entries of a three-person group. See _How large a file_ below.

### Restoring as a new group

| In the file             | In the new group                                                     |
| ----------------------- | -------------------------------------------------------------------- |
| Expenses and repayments | Every one, amount for amount, with its date and notes                |
| Spending or income      | The way each entry was recorded                                      |
| Splits                  | As stored — and as typed, so editing an entry shows the same split   |
| Multiple payers         | Restored                                                             |
| Categories              | Restored                                                             |
| Converted amounts       | **Restored as stored** — every total, part and rate, none recomputed |
| People                  | Every place, under its name; who had left stays left                 |
| Recurring expenses      | Restored **paused**, with how far each had got                       |
| Receipts                | Copied, where this server still has them and you may see them        |
| Links and invitations   | **Not restored** — send new ones from People                         |

You choose which place is yours; that one is linked to your account and you
own the copy. Everybody else comes back as a name with no account, as a
person added by name would be, until you invite them again. Recurring
expenses come back paused so that nothing is charged twice while the original
is still running; resume each one when you are ready. Guest links, the group's
join link, reminders, notifications and the import's memory of what it has
already read do not come back.

A place that carried an address in the original keeps it in the copy, as
Export does. So once its owner has a verified account with that address, they
are offered the place at sign-in, unticked, beside any guest seats they hold —
and only if it is the one place with that address in the copy and they have no
place there already. Someone who had joined with their own account carried no
address on their place, and is invited from People instead.

Two places that were merged into one in the original come back as one: the
folded place is not in the export, since its history became the kept place's,
and a repayment that ran between the two comes back marked as between one
person's own places, out of everybody's balance as before.

The copy's activity starts with one line saying what it was made from and as
of which day. Its own name defaults to the original's with the backup's date
after it, and can be changed on the sheet.

**Receipts** are files, and a backup holds only their names. A receipt comes
back only when the file is still on this server, belongs to the very group and
entry the backup says it does, and you are still a member of that group — the
copy then gets its own file, not a share of the original's, so deleting one
group never takes the other's receipts with it. A receipt that fails any of
those is left out, and the sheet says how many before you press Restore.

The 1 MB limit of the import screen does not apply: a restore reads up to
25 MiB of JSON, the ceiling every upload on the server has. A file that does
not add up — a share that does not sum to its entry, a person named who is not
in the group, an amount that is not whole cents — is refused whole, with
nothing written.

A backup written before December 2026 restores too, with less: it does not
say who had left, how each split was typed, or a recurring expense's payers.
Everybody comes back in the group, the shares stand as stored, and a recurring
expense the file cannot describe is left out and counted on the sheet. Its
converted parts are worked out again from the stored totals by the function
that first split them, and the totals themselves are the file's.

### Importing into a group you made

| In the file             | On import                                               |
| ----------------------- | ------------------------------------------------------- |
| Expenses and repayments | Restored, amount for amount                             |
| Spending or income      | Restored the way each entry was recorded                |
| Multiple payers         | Restored                                                |
| Categories              | Restored as the code they were filed under              |
| People                  | Offered in the preview, matched by name or added as new |
| Recurring expenses      | **Not restored** — set them up again                    |
| Receipts                | **Not restored** — the file lists them, not their bytes |
| Converted amounts       | **Not restored** — see _Currency handling_ below        |

Whether an entry was money out or money in comes back with it. A backup
written before Balancia recorded income says nothing about direction, and every
entry in one restores as spending — which is what all of them were.

People are matched by their ID inside the file, not by the name printed beside
each share, so a rename between two exports never splits one person in two.
Where a group held two people with the same display name, the repeat is
numbered (`Ada (2)`) rather than merged, and the preview lets you point each
one at the right person.

Restoring the same file twice is safe: rows are fingerprinted by content, so
the second run skips everything it already wrote. Two entries that read exactly
alike — the same coffee bought twice on one day — both come back; see
_Re-running an import is safe_ below.

A backup from a newer version of Balancia is refused rather than half-read —
its `exportVersion` is higher than the one this instance knows.

### Restoring somewhere else

Nothing in the file ties it to the instance that wrote it. The same JSON
restores into a different Balancia — your own server, or somebody else's — as
long as its version is not older than the one that made the file.

---

## Importing from Splitwise

Balancia reads two Splitwise formats:

| Format               | Where it comes from                                     |
| -------------------- | ------------------------------------------------------- |
| **Group CSV export** | Splitwise → open a group → _Export as spreadsheet_      |
| **JSON backup**      | A Splitwise API/backup export that holds a single group |

An account's JSON backup covers every group the account was ever in, and an
import goes into one Balancia group. So a file whose expenses come from more
than one Splitwise group is refused, and expenses outside any group count as a
group of their own. Export each group as a spreadsheet instead and import each
into a Balancia group of its own.

Versions up to and including 3.2.1 did not look: they merged every group in the
backup into the one it was imported into, with one set of balances across all
of them. If that
happened to you, import the spreadsheets into new groups and then delete the
merged one, after moving over anything entered in it since.

### The workflow

Importing is deliberately several steps rather than one upload button, because
the interesting decisions — who is who, what will be skipped — need a human.

1. **Create the Balancia group first.** Choose its currency mode now: `separate`
   keeps each currency balanced independently, `converted` folds everything into
   one base currency. This cannot be changed later without reinterpreting every
   amount.
2. Open the group's settings → **Export or import** → **Import data**, or `/groups/<id>/import`.
   Your own settings → **Data** asks for the group first and leads to the same
   screen, and so does **Import** on a dashboard with no group yet, which makes
   one on the way.
3. **Upload the file.** It is parsed on your own server. Nothing is sent
   anywhere. One file can be up to 1 MB — see _How large a file_ below.
4. **Read the preview.** It reports how many expenses and repayments were found,
   which currencies appear, which people the file names, and every row that will
   be skipped along with the reason.
5. **Map the people.** Each name from the export becomes either an existing
   participant or a new one. Exact name matches are pre-selected; check them.
   If none of the names is spelled as yours is in the group, you are asked which
   one is you, so that you do not end up in the group twice.
6. **Import.** Everything commits in one transaction, and each row inside it
   in a savepoint of its own: a row that fails — whether the importer or the
   database refuses it — is rolled back alone and recorded as failed, and the
   rest still land.
7. **Read the report**: imported, skipped, failed.

The people you match are checked against the file before anything is written:
every name must be one the file named, and every person one who is still in
the group. A preview left open while somebody was removed from the group is
refused with a message saying to read the file again.

Two imports into one group take turns. The same file committed from two tabs
at once adds its rows and its people once.

### Re-running an import is safe

Every row gets a fingerprint — a hash of its meaningful content (date,
description, amount, currency, participants) scoped to the group.

A file can hold the same line more than once and mean it: two coffees at the
same price on one morning, split the same way, or the same repayment made twice
in a day. So a line is also counted against the lines before it that read
exactly alike, and the second copy is fingerprinted as the second — imported
beside the first, not taken for it. Only identical lines count, so a later
export that adds other rows before or between them leaves each copy's
fingerprint where it was.

Committed fingerprints are stored, so:

- Importing the same file twice imports **nothing** the second time; the preview
  says "5 already imported" before you commit.
- A partially failed import can be retried; rows that already landed are skipped.
- Two exports that overlap only import the rows that are genuinely new.
- A Splitwise payment an older version of the importer took for an expense is
  still known by the expense's fingerprint, so importing the file again does
  not add the payment beside it.
- A file an older version imported short — every copy of a repeated line but
  the first left out — brings in exactly the missing copies when it is
  imported again. See _If a file held the same line twice_ below.

This is checked by an integration test and an end-to-end journey, because
"balances silently doubled" is the worst possible outcome for this feature.

### What comes across

| Splitwise                       | Balancia                                         |
| ------------------------------- | ------------------------------------------------ |
| Expense                         | Expense, with per-person shares as exact amounts |
| Payment / "Settle all balances" | Repayment, not spending                          |
| Negative cost (a refund)        | Income, filed under _Refunds_                    |
| Category                        | Category (free text)                             |
| Date                            | Expense date                                     |
| Currency                        | Currency, kept as-is                             |
| People (columns or `users[]`)   | Participants, per your mapping                   |

**How a payment is told apart in the CSV.** The spreadsheet has no column that
says "this is a payment", so the importer reads one from the row:

- a description of `Payment` or `Settle all balances` (or `Pago`, `Zahlung`),
  or a cost of zero, is a payment whatever else the row says;
- a row in the `Payment` category, or described as `<one person> paid <another>`
  with both names spelled as their columns — `Bob paid Carol`, the way
  Splitwise exports a payment recorded in its app — is a payment when the row
  moves one amount from one person to one other, and nobody else's column
  changes. A `Payment` row that splits a cost between three people is an
  expense somebody filed oddly, and is imported as one.

A payment row that names more than two people — a "Settle all balances" across
a whole group — only gives each person's net, not who paid whom. It is recorded
as one payment for each pair, enough to cover every net, and the preview says
which pairs it chose. Each person's balance comes out exactly as in Splitwise;
the pairs are the importer's.

The JSON backup marks each payment outright (`payment: true`, with the payer's
`paid_share` and the recipient's `owed_share`), so none of this applies to it.
It skips a payment that does not have exactly two parties rather than guess
the pairs.

**Split methods are not preserved as methods.** Splitwise exports the _result_
of a split, not the rule, so every imported expense is stored as an exact-amount
split whose totals match the source exactly. Balances are identical; only the
"split equally" label is lost. Expenses you create in Balancia afterwards keep
their method.

**A negative cost comes across as income.** Splitwise records money that came
back — a refund — as an expense with a negative cost, and each person's column
is still their net for the row. Balancia never stores a negative amount; it has
income for money coming in, so the row is imported as income of the same size,
filed under _Refunds_, with every sign turned round. The balances come out
exactly as the export's columns say. Splitwise's JSON backup is read the same
way, and a payment with a negative amount there becomes a repayment in the other
direction.

**Imported expenses keep their original currency and carry no exchange rate.**
Inventing a historical rate would be worse than leaving it unset. In a
converted-currency group they are balanced in that currency, beside the base —
see _Currency handling_ below — and re-entering one with the rate you want is
what folds it into the base currency.

### If you imported a CSV before October 2026

Until the end of September 2026, the CSV importer read a Splitwise payment the
wrong way round: a payment Blaise made to Ada was recorded as Ada paying
Blaise, which moves both of them by twice the amount. Expenses were read
correctly, and the JSON backup was never affected. Only the rows the preview
counted as payments were — in the file, a row described as `Payment` or
`Settle all balances`, or with a cost of zero.

To check a group, compare its balances with the **Total balance** row at the
end of the file you imported. If they agree to the cent, nothing needs doing.
If they do not, open each payment the import created — dated as in Splitwise,
with the row's description as its note — and swap who paid and who received,
or delete it and record it again.

Do not import the same file again to repair it. A payment now reads the other
way round, so the import no longer recognises it as one it already wrote: it
adds it again beside the reversed copy, and the two cancel out as if the
payment had never happened. If that has already happened, delete the older
copy of each payment, the one going the wrong way.

Two more kinds of row were misread until then:

- **A payment recorded in Splitwise's app** — `Bob paid Carol`, in the
  `Payment` category, with its amount as the cost — came in as an **expense**:
  described `Bob paid Carol`, filed under `Payment`, paid entirely by Bob and
  owed entirely by Carol. The balances are right, because an expense one
  person pays wholly for another moves both of them exactly as the repayment
  does. What is wrong is the spending: the amount counts toward the group's
  total spend, shows as a `Payment` slice in the spending by category, and sits
  in the transactions list as an expense rather than a settlement.

  Nothing needs doing unless you want those figures right. To turn one into
  the repayment it was, delete the expense and record a repayment from
  **Settle up**, Bob as who paid and Carol as who received it, with the same
  amount and date. Nobody's balance moves.

  Importing the same file again is safe for these rows, and does not convert
  them either: the import knows each one as the expense it wrote, and skips
  it whether that expense is still there or you have already replaced it by
  hand.

- **A "Settle all balances" row naming more than two people** was recorded as
  a single payment between the first two people on it with an amount, for the
  whole of the first one's. Everyone else on the row was left out, so the
  group's balances do not match the **Total balance** row. Correct that
  payment and record the missing ones by hand, as above, until they do.

### If you imported a CSV before October 2026

Until the end of September 2026, the CSV importer read a Splitwise payment the
wrong way round: a payment Blaise made to Ada was recorded as Ada paying
Blaise, which moves both of them by twice the amount. Expenses were read
correctly, and the JSON backup was never affected. Only the rows the preview
counted as payments were — in the file, a row described as `Payment` or
`Settle all balances`, or with a cost of zero.

To check a group, compare its balances with the **Total balance** row at the
end of the file you imported. If they agree to the cent, nothing needs doing.
If they do not, open each payment the import created — dated as in Splitwise,
with the row's description as its note — and swap who paid and who received,
or delete it and record it again.

Do not import the same file again to repair it. A payment now reads the other
way round, so the import no longer recognises it as one it already wrote: it
adds it again beside the reversed copy, and the two cancel out as if the
payment had never happened. If that has already happened, delete the older
copy of each payment, the one going the wrong way.

Two more kinds of row were misread until then:

- **A payment recorded in Splitwise's app** — `Bob paid Carol`, in the
  `Payment` category, with its amount as the cost — came in as an **expense**:
  described `Bob paid Carol`, filed under `Payment`, paid entirely by Bob and
  owed entirely by Carol. The balances are right, because an expense one
  person pays wholly for another moves both of them exactly as the repayment
  does. What is wrong is the spending: the amount counts toward the group's
  total spend, shows as a `Payment` slice in the spending by category, and sits
  in the transactions list as an expense rather than a settlement.

  Nothing needs doing unless you want those figures right. To turn one into
  the repayment it was, delete the expense and record a repayment from
  **Settle up**, Bob as who paid and Carol as who received it, with the same
  amount and date. Nobody's balance moves.

  Importing the same file again is safe for these rows, and does not convert
  them either: the import knows each one as the expense it wrote, and skips
  it whether that expense is still there or you have already replaced it by
  hand.

- **A "Settle all balances" row naming more than two people** was recorded as
  a single payment between the first two people on it with an amount, for the
  whole of the first one's. Everyone else on the row was left out, so the
  group's balances do not match the **Total balance** row. Correct that
  payment and record the missing ones by hand, as above, until they do.

### If a file held the same line twice

Until October 2026, a line that appeared more than once in one file — the same
date, description, amount and currency, paid and owed by the same people — was
imported once. Every copy after the first was taken for the first, already
imported, and the report counted it as skipped. This was true of every format:
a Splitwise CSV, a Splitwise JSON backup and a Balancia backup alike. A group
imported from such a file is short by those copies, and its balances do not
match the file's **Total balance** row.

Importing the same file again now repairs it. The first copy of each line is
recognised as already imported, as before; the copies after it are new to the
group, and the preview counts them among the rows it will import, not among
those already imported. So a file you expected to import nothing that offers
to import a row or two is offering exactly the missing copies.

A repeated `Bob paid Carol` line that an older import read as an expense comes
in the same way: the first copy is known by the expense it was written as, and
the second arrives as a repayment beside it. The two move Bob and Carol exactly
as two repayments would, so the balances come out where the file has them.

Check one thing before you confirm: whether you already added a missing copy by
hand. If you did, importing adds it a second time. Either skip the re-import,
or delete one of the two afterwards.

### What gets skipped, and why

The preview lists every skipped row. Common reasons:

- **A date that can be read two ways.** Splitwise writes `2026-07-03`, but a
  spreadsheet that opens the export and saves it writes the date its own way,
  and `03/07/2026` is 3 July in one country and 7 March in another. One date in
  the file that can only be read one way, such as `14/07/2026`, settles all of
  them. With none, or with some of each, the row is skipped rather than
  guessed, and the preview shows both readings. Write those dates as
  `2026-07-03` and import the file again: the rows already imported are
  recognised and not added twice.
- **Unrecognised date.** Dates with dots, `03.07.2026`, are read day first.
  Anything else that is neither that nor one of the forms above is skipped. So
  is a date that has the right shape but is not a day, such as `2024-02-30`, in
  every format, rather than refused by the database at commit.
- **An amount too large to record.** Anything past 10¹⁸ minor units, the same
  ceiling the expense form has, is skipped.
- **Unsupported currency.** Only active ISO 4217 codes are accepted.
- **Unreadable amount.** Both `1,234.56` and `1.234,56` are understood;
  anything else is skipped rather than guessed.
- **Nobody appears to have paid.** A row whose participant columns are all
  zero or negative carries no payer.
- **Totals that do not reconcile** (JSON only). If `paid_share` and `owed_share`
  do not both add up to the expense cost, the row is skipped rather than
  imported unbalanced.
- **Deleted expenses** (JSON only) are ignored.
- **Shares that pull in different directions** (JSON only). A row where some
  paid or owed shares are negative and others positive describes neither
  spending nor income, and is skipped.

Export layouts vary by year and locale, so nothing is read positionally:
columns are found by name with several aliases, the separator (`,`, `;` or tab)
is detected, and the trailing "Total balance" summary row is dropped.

### Text longer than Balancia keeps

Some rows are kept but shortened, and the preview lists each one. A
description is cut to 200 characters, a note to 2,000 and a category to 60 —
what the forms accept, so an imported entry can be edited like any other. A
name longer than 120 characters is shortened when the person is added. Nothing
is dropped for being long: a description is not worth losing an expense from
the balances over. Shortening does not change the row's fingerprint, so a file
imported before these limits existed is still recognised on a second run.

### How large a file

One file can be up to 1 MB. The file travels to the server in a single request
whose size the framework caps, so a larger one is refused as it is chosen, with
the limit named, rather than failing on the way. For a three-person group that
is some fifteen thousand rows of a Splitwise CSV, but only about nine hundred
entries of a Balancia backup, whose JSON spells out every payer and share; a
Splitwise JSON backup is wordier still. A Splitwise history too long for its
JSON backup can come across as per-group CSV exports instead. A Balancia backup
past the limit cannot go through the import screen; one from a cloud backup can
be restored as a new group, which reads up to 25 MiB (see _Restoring as a new
group_ above).

A Spliit export reaches the limit at roughly a thousand entries of a
three-person group, and sooner where entries have been edited often, because it
carries the group's activity history. The history is not imported, so it can be
taken out first: `jq 'del(.activities)' export.json > smaller.json`.

### Currency handling

Balancia never converts during an import. If a Splitwise group mixed
currencies:

- In a **separate** group, each currency gets its own balance. Nothing to do.
- In a **converted** group, imported foreign expenses and repayments stay in
  their original currency with no rate, so they contribute to their own
  currency's balance until you re-enter them. The group then shows its base-currency
  balances first and one more list per such currency — `€` and `¥` side by side,
  exactly as a separate group would — and each list sums to zero on its own.
  Statistics count those rows under their own currency too; a yen amount with no
  rate is never added into a euro total.

Re-entering an expense with a rate is what moves it into the base. A repayment
you record in Balancia afterwards is converted into the base currency like any
other, so it settles the base list rather than the imported one.

The simplest path for a mixed-currency Splitwise group is to import into a
`separate` group.

The same holds for a restored backup. A `converted` group's export carries the
rate each expense and repayment was converted at, but the staging model has
nowhere to put a historical rate, so a restored row comes back in the currency
it was entered in, is balanced there, and the preview warns how many rows that
affects.

---

## Importing from Spliit

Balancia reads Spliit's **JSON export** of one group: open the group in Spliit,
on its expenses, and choose _Export_ → _Export to JSON_. It goes through the
same preview, people matching and duplicate check as every other file, into a
Balancia group you made first.

Spliit's **CSV export is refused**, with a message saying to use the JSON. The
CSV gives the payer their own share rather than what they paid, so an expense
somebody paid without being part of it names no payer at all.

| Spliit                                 | Balancia                                            |
| -------------------------------------- | --------------------------------------------------- |
| Expense                                | Expense, with per-person shares as exact amounts    |
| Reimbursement                          | Repayment; one to several people is one for each    |
| Negative amount (income)               | Income                                              |
| Title, notes, date                     | Description, notes, expense date                    |
| Category                               | Matched to Balancia's, or kept as text              |
| Group currency                         | Currency of every entry                             |
| Expense entered in another currency    | The converted amount; the original goes in the note |
| Participants, with or without expenses | Offered in the preview                              |
| Repeating expense                      | The entries in the file; no schedule is set up      |
| Receipts                               | **Not in the export**                               |
| Activity history, group description    | **Not imported**                                    |

**Each split is worked out again.** The file holds a split as weights (shares,
percentages, amounts, or "evenly"), not what each person owes. Balancia divides
each total as Spliit does, down to who gets the odd cent, so that the balances
match. The split is stored as exact amounts, so the method's name is lost.

An export made by a Spliit from before August 2026 does not identify each
expense, which Spliit uses to choose who gets the odd cent. The preview says how
many entries that touches; for each of them a balance can differ from Spliit's
by the smallest unit of the currency.

**The group needs a currency Balancia can name.** A Spliit group made before
April 2025, or set to a custom currency, has only a symbol. `€` is read as euro,
and a symbol that is itself a currency code (`CHF`) as that currency. Anything
else, `$` among them, is refused: in the group's settings in Spliit, choose the
main currency from the list, save, and export again.

Amounts are never rounded. Spliit counts some currencies (forints and rupiah
among them) without decimals, and those come across exactly; an entry with more
decimals than Balancia keeps for its currency is skipped and listed in the
preview.

People who share a name are numbered (`Alex (2)`) rather than merged.

The layout is read from Spliit's own export code
(`src/app/groups/[groupId]/expenses/export/json/route.ts` in
`spliit-app/spliit`) and the way a split is divided from its
`src/lib/shares.ts`, as they stood on `main` at commit `f293974` (November
2026). The tests use files built to that layout, not ones downloaded from a
running Spliit.

---

## Importing from something else

There is no adapter for other services yet — the ones that exist read
Splitwise, Spliit and Balancia's own export. The import layer is built as adapters
(`src/modules/imports/`), each of which turns a file into the same staging
model, so adding one is contained work:

1. Implement `ImportAdapter` — a `detect()` and a `parse()` that produce
   `StagedExpense` and `StagedSettlement` rows.
2. Register it in the adapter list in `src/modules/imports/service.ts`.
3. Add an **anonymised** fixture under `tests/fixtures/` and tests covering the
   sum invariants and the malformed cases.

Everything downstream — preview, participant mapping, fingerprinting,
transactional commit, retry safety — is format-agnostic and comes for free.

Contributions are welcome; see [CONTRIBUTING.md](../CONTRIBUTING.md).

---

## Moving a Balancia instance

Moving between servers is a backup and a restore, not a migration. See
[backup-and-restore.md](backup-and-restore.md).

Two things to watch:

- **Copy the old `.env` across** rather than generating a new one, or the new
  instance cannot open the database it was given.
- **If the domain changes, every passkey stops working.** Credentials are bound
  to the relying-party ID by the authenticator. Passwords are unaffected; users
  register a new passkey on the new domain. To avoid this, set `WEBAUTHN_RP_ID`
  to a parent domain you intend to keep _before_ people register passkeys.

## Leaving Balancia

Your data is yours and it is in a standard PostgreSQL database with a
documented, normalized schema (`src/lib/db/schema/`). To take it elsewhere:

```bash
# Everything, portable
docker compose exec -T db pg_dump -U balancia -d balancia --format=plain --no-owner > balancia.sql

# Or specific tables as CSV
docker compose exec -T db psql -U balancia -d balancia -c \
  "\copy (SELECT * FROM expenses WHERE deleted_at IS NULL) TO STDOUT WITH CSV HEADER" > expenses.csv
```

Amounts are integer minor units — divide by 100 for a two-decimal currency, and
mind that JPY has no minor unit while KWD has three.
