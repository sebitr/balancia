# Balancia frequently asked questions

Short answers to the questions people ask before using or self-hosting
Balancia.

## What is Balancia?

Balancia is free, open-source software for splitting shared expenses. A group
records who paid, who benefited and how each transaction should be divided;
Balancia calculates the balances and suggests the repayments needed to settle up.

It works for trips, shared homes, couples, families, events, clubs, teams and
other groups where the same people regularly share costs or income.

## Is Balancia a Splitwise alternative?

Yes. Balancia covers the core shared-expense workflow and can import a
Splitwise CSV export or JSON backup. Its defining difference is control: you
can run Balancia on your own server, inspect the complete source code and keep
the database and receipts on infrastructure you choose.

Read [Balancia vs Splitwise](compare-splitwise.md) for a fair comparison,
including the responsibilities that come with self-hosting.

## Is Balancia a tricount alternative?

Yes. Both products record group expenses, divide costs and calculate how to
settle up. Balancia is designed for people who want open-source software,
self-hosting, complete JSON/CSV/Excel exports or control over how currencies
are balanced. tricount is a managed mobile service with native apps and offline
expense entry.

Balancia does not currently import tricount data directly. Read
[Balancia vs tricount](compare-tricount.md) for the feature, privacy and
migration differences.

## Is Balancia free?

Yes. [balancia.app](https://balancia.app) offers free accounts without asking
for a payment card, and no feature is reserved for a paid plan. The source code
is available under the AGPL-3.0-or-later licence.

Self-hosting software is free, but the server, domain, storage, email delivery
and operational time are the operator's responsibility.

## Does everyone in a group need an account?

No. A member can create a revocable guest link for one participant. A guest can
view the group, add and edit expenses, record repayments and upload receipts.
Guests cannot manage people, invitations, ownership or group settings.

The link grants access to that participant, so it should be shared privately
and revoked if it reaches the wrong person.

Somebody who is a guest in one of your groups does not have to be typed again
in the next: "From your groups", under the field that adds a person, offers
guests as well as people with an account. Picking a guest adds their name to
the group and nothing else, so they still need a link to open it.

A guest link opens one seat in one group. Somebody who is a guest in several
groups can open each group's link in the same browser: each is added beside
the others, and `/groups` lists them as "Your groups on this device". The
browser keeps up to ten; opening an eleventh takes the one opened longest ago
off the device, and its link still opens it. Removing a group from the device
leaves the seat and its link as they were.

Opening a group's shared link again, in a browser that already holds a guest
seat in that group, opens the group. In any other browser the link asks who
you are, because it is the same link for everybody; a guest moving to another
device needs their own personal link, from the group's owner.

A guest who opens the installed app is taken to their group, or to the list of
groups when the browser holds several. The homepage and the sign-in page offer
the same way back.

Making an account, or signing in, on a device that holds guest seats shows
"Bring your groups into your account": every group on the device, with the
name you have there, where you stand in each currency and how many expenses
you are in, all ticked. Nothing moves until you confirm, and a group you
untick stays on the device as a guest place. A group you are already in with
your account is shown but cannot be ticked, so bringing groups in never
merges two places; **This is also me** beside it is how to merge them (below).
Where the instance asks you to confirm your email address first, the list
appears once you have confirmed it and signed in on the device that holds
the groups.

The same list also shows places somebody added your email address to, in a
group where you have no account yet: "Added with your address", with the
group, the name and where it stands. These start unticked, since it was
somebody else who typed the address, and nothing moves until you tick one and
confirm. They are offered only once your address is confirmed, which on a
server without a mail server is never for an account made with a password, and
never in a group you are already in. A group's owner can also ask your account
to take a guest's place in their group; you see the group, who asked and the
name, and the group's balance only after you press **Accept**. Nothing links a
place to your account by itself: not a matching name, not a matching address,
not the owner.

## Can I see what one person and I owe each other in all our groups?

Yes, with an account. On Home, press **People** under your total. Each person
you share a group with has one row, and opening it shows the total between you
in each currency, then the groups it comes from. Different currencies are never
added together.

You still record a repayment in one group at a time, since it is an entry in
that group. If Grace owes you in one group and you owe Grace in another, that is
two repayments, and the page says so rather than calling it settled.

People are matched by their account, or because somebody picked the same guest
from another group, and never by name. A guest whose name was typed again in
each group is a row for each.

## I have two places in one group. Can they become one?

Yes, when one of them is your account's and the other is a guest place. On the
device that holds the guest place's link, signed in with your account, the
"Bring your groups into your account" list shows that group as one you are
already in, with **This is also me** beside it. That opens a preview: both
places, the name that stays (you choose), your balance before and after in each
currency, and everything that moves. Nothing happens until you press. A
group's owner can also start it, from the People page: open your row and
choose **Merge with…**. You are then asked in your notifications, with the same
preview, and nothing moves until you press **Accept**; **Keep both** leaves
the two places as they are. Expenses, repayments, recurring expenses
and receipts move to the place you keep, and the shares of an expense you were
in twice are added together, never re-split, so nobody else's balance moves
by a cent. A repayment between your two places stays in the history, marked
as between your own places, and changes nobody's balance.

If the two places were never in the same expense, recurring expense or
repayment, your press is enough. If they were, an owner confirms too. Two
places that both belong to accounts are never merged. An owner asked to
confirm sees the same preview in their notifications, with **Merge them** and
**Keep both**.

A merge can be undone for 30 days, by you or by the owner who confirmed it —
from the message that says it is done, or from its line in the group's
activity — as long as nothing it rewrote has been edited since; the refusal
names the entry. Whoever undoes it has to be in the group still, and a merge of
your places cannot be undone by the owner after you have left, unless you are
put back first. An archived group is restored first, as for any other change.
After 30 days the record that makes Undo possible is deleted and the merge
stands. The guest place's link stops working when it is merged, and an
Undo does not bring it back.

## Which split methods are supported?

An expense or income entry can be divided:

- equally;
- by exact amounts;
- by percentages;
- by weighted shares, such as three shares to two; or
- equally with adjustments, such as "equally, but Ana pays 5 more".

One transaction can also have several payers. Balancia validates that the
payers' amounts and the participants' allocations match the total exactly.

## How does Balancia avoid rounding errors?

Money is stored as integer minor units: cents for EUR and USD, whole units for
JPY, and thousandths for KWD. Splits use a deterministic largest-remainder
allocation, so the parts always add up to the original total. Balancia also
asserts that every set of balances sums to zero.

The [financial correctness guide](financial-correctness.md) explains the model
and its tests.

## How does multi-currency expense splitting work?

When a group is created, it chooses one of two modes:

1. **Separate currencies:** EUR, USD, JPY and every other currency keep their
   own balances and repayments.
2. **Converted:** each foreign expense is converted into the group's base
   currency using a rate stored with that expense.

Stored exchange rates never silently change later. An administrator can enable
daily rate suggestions drawn from central-bank data for 165 currencies, or
users can enter a rate manually.

## Can I import an existing Splitwise group?

Yes. Upload a Splitwise group's CSV export, or a JSON backup that holds one
group, inspect the preview, map people to accounts and confirm the import. The
same file can be processed again without duplicating previously imported
records. A backup covering several groups is refused: export each one instead.

See the [migration guide](data-migration.md) for supported fields and known
limits.

## Can I export or leave with my data?

Yes. Any group can be downloaded as:

- JSON containing the complete group record with exact stored amounts;
- CSV for broad compatibility; or
- an Excel workbook.

Every row in the CSV and the workbook says whether the entry was spending or
income, so a total taken from the file does not add the two together.

Self-hosters also control the PostgreSQL database and receipt storage directly.
Receipts are not yet bundled into the group export and must be downloaded
separately.

This portability is intentional: you should be able to leave Balancia without
losing access to the records you created or needing a paid export feature.

## Can I use Balancia with Claude, ChatGPT or another AI assistant?

Yes. Every Balancia instance is a remote
[Model Context Protocol](https://modelcontextprotocol.io) (MCP) server at
`/mcp`, and it is also the sign-in server the assistant sends you to. In Claude
or ChatGPT you add a custom connector with your instance's address, sign in to
Balancia when it asks, and press **Allow**. There is nothing to install and no
key to copy. Editors that cannot do the sign-in, such as Cursor and VS Code,
take an [API key](mobile-api.md#api-keys) instead.

You can then ask who owes whom, what a trip has cost so far, or have the
assistant record an expense — "I paid 63.90 for dinner at Taberna, split with
Marta."

You stay in control. The consent screen starts on **read only**, you choose
whether the assistant may see every group or only one, and **Settings → AI
assistants** lists each connection and ends it with one press. The assistant
acts as you, with your permissions in each group. It cannot change your account,
add or remove people, create invitations, export or delete a group, or see
anybody's payment details or email address.

Which plans of an assistant allow a custom connector is up to its maker. An
administrator can switch the whole thing off with `AGENT_ACCESS=false`. See
[AI assistants](ai-agents.md) for the steps for each assistant, how to use one
safely and how to fix a connection that does not work.

## Does Balancia send expense data to an AI service?

Not by itself. Automatic category suggestions run locally, receipt scanning
reads the photo on your own device by default, and imported files are parsed on
the instance. Balancia calls no AI service, with one exception that an
administrator has to choose: an instance can be set to read receipts on the
server (`RECEIPT_OCR_PROVIDER`), and a person who picks that reader for a scan
sends the photo through the server to the provider the administrator configured
— which may be a model on the administrator's own hardware. See
[Receipt scanning](receipt-scanning.md).

The other exception is one you start: when you connect an AI assistant, what it reads
of the groups you allow goes to whoever runs that assistant — Anthropic, OpenAI
or the maker of your editor — under their terms. See
[AI assistants](ai-agents.md#using-one-safely).

Optional services such as email, push delivery, S3-compatible storage, exchange
rate suggestions or Sign in with Apple make network requests only when an
administrator explicitly configures them.

## What telemetry does Balancia collect?

A self-hosted instance starts with telemetry off. An administrator can opt in
to one anonymous weekly report and can inspect the exact payload before it is
sent. Reports contain version, enabled-feature flags and activity ranges. They
never contain amounts, names, group names, receipts, identifiers, IP addresses
or the instance address.

The full contract is documented in [telemetry.md](telemetry.md).

## How hard is Balancia to self-host?

The basic install is three commands after cloning the repository:

```bash
./scripts/bootstrap.sh
docker compose up -d --build
```

Docker Compose starts PostgreSQL, runs migrations and launches the web app,
which runs its own background jobs — two containers in total. A production
instance also needs a domain,
HTTPS, backups, updates and monitoring. The
[self-hosting guide](self-hosting.md) includes Caddy, Traefik and nginx examples.

## Can I get a group back as it was last week?

Yes, as a copy. The server keeps each group as it stood at the end of every day
it changed: one a day for the last 30 days, then one a month for the last 12.
Members find them under the group's settings → Earlier versions and can open
any day, read-only. The owner can make a copy from one: a new group, theirs,
with the entries and balances of that day. The group itself is never changed
by it, apart from a line in its activity saying a copy was made. Everybody who
is still a member is asked whether to take their place in the copy; nobody is
put in it without saying yes.

These are not backups. They are kept by this server, which can read them, in
the same database as the group; if the server is lost, so are they. A copy only
you can open is what [cloud backup](cloud-backup.md) is for. Earlier versions
leave out e-mail addresses and do not keep receipts alive: a receipt deleted
since is not in the copy. An administrator can stop new versions being kept,
under Administration; those already kept stay until they are too old.

## Can I get back a group I deleted?

For 30 days, as a new group, if the server had kept earlier versions of it.
Deleting a group still deletes it for everyone at once, with its receipts.
But the versions the server kept are held for the owner who deleted it, under
Settings → Data & imports → Deleted groups, with the days left. Open one, pick
a day, and "Restore as a new group" makes a group of yours with that day's
entries and balances — the same copy as from a group's earlier versions,
except that nobody is asked to join: the group no longer exists, so the
server cannot tell who was still in it. Invite people from People. Receipts
do not come back; their files were deleted with the group. You can restore
more than once until the 30 days are up; then everything goes for good.

Only the account that deleted the group sees it there, not its other members.
The delete confirmation tells you which applies: if the group had no earlier
version yet, or the administrator has stopped keeping them, it says deletion
is final, and it is. A group deleted because the last account in it closed is
never held, and closing your account removes the deleted groups you held.

## Can I back my groups up to my own cloud?

Yes, if you own them. Under Settings → Data → Cloud backup, an owner connects a
Google Drive, a Dropbox, a OneDrive (personal accounts), any S3-compatible
bucket or any WebDAV server such as Nextcloud, and chooses how often. Each backup
is encrypted before it leaves the server, to a recovery key that only you hold,
so neither the server nor the cloud can read it. The cost of that is real: lose
the key and the backups cannot be opened by anyone. See
[cloud backup](cloud-backup.md).

## Does Balancia have a mobile app?

Balancia is an installable progressive web app. On supported phones and
desktops it can be added to the home screen and launched like an app. There is
no separate App Store or Play Store package.

## Does Balancia work offline?

Partly. You can add an expense or income with no connection: it is kept on your
device, marked as waiting, and sent when you are back online. A group is
available offline once you have opened its add screen on that device.

Editing an existing entry, recording a repayment and reading up-to-date
balances still need a connection, because each depends on what other people may
have changed meanwhile. [Offline expense entry](offline.md) has the details.

## Is Balancia production-ready?

The initial production feature set is implemented and tested, and the hosted
instance runs the same repository. Balancia is still young software maintained
by a small project: there are no long-term-support branches, native mobile apps
or high-availability deployment automation.

Review [implementation-status.md](implementation-status.md), including known
limitations, before using it for a critical deployment.

## Which licence does Balancia use?

Balancia uses AGPL-3.0-or-later. You can run it unmodified for yourself or an
organization. If you modify it and let other people use that version over a
network, you must offer those users the corresponding source code under the
same licence.

The [licensing guide](licensing.md) explains common cases in plain language.

## Where can I get help?

Use the route that matches the request:

- questions and setup help: [GitHub Discussions](https://github.com/sebitr/balancia/discussions);
- reproducible bugs: [bug report](https://github.com/sebitr/balancia/issues/new?template=bug_report.yml);
- product ideas: [feature request](https://github.com/sebitr/balancia/issues/new?template=feature_request.yml);
- vulnerabilities: follow [SECURITY.md](../SECURITY.md) and do not post publicly.

See [SUPPORT.md](../SUPPORT.md) for what information to include.
