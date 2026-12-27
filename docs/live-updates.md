# Live groups

When a group is open on somebody's screen and somebody else changes it, a
button appears over the page: "2 changes. Show them". Pressing it brings the
page up to date.

**Nothing on the page moves by itself.** A balance that changes while it is
being read out, or a row that slides from under a finger, is worse than one a
minute old. So the reader is told, and decides.

It is an extra. Where it cannot be had, Balancia behaves as it did before there
was one: the page catches up on a reload, or on returning after a minute away
(`src/components/layout/refresh-on-return.tsx`).

What is not saved yet is a different matter, and is shown at once: see
[Entries being written](#entries-being-written).

## The way a change travels

1. `recordActivity` writes the activity row, and the same statement calls
   `pg_notify`. PostgreSQL holds the notice until the transaction commits and
   drops it with a rollback, so nobody hears of something that did not happen.
2. Each server process with a page open keeps one connection of its own on
   `LISTEN`. It opens with the first stream, closes a minute after the last,
   and comes back on its own when it is dropped, waiting longer each time.
3. A notice makes the process count again for every open page of that group, and
   send each its number over server-sent events, from
   `GET /api/groups/:id/live`.

**A notice carries no content.** It holds two identifiers, the group and who
did it, and the stream answers it with a number. Names, amounts and descriptions
of what was saved are read by the page, through the checks every page makes. What
is being written has no page to be read from, so the stream does carry that,
read from the database for each reader after the same checks. An import of a thousand
rows is one notice, since PostgreSQL sends identical payloads of one
transaction once.

## What is counted

A page is rendered with a _mark_ (`src/modules/live/mark.ts`): how many changes
by other people the database showed just before the page read its own data. The
stream answers how many more there are now.

It is a count and not a time because times miss changes. A change carries the
time it was written and is visible once it commits, so one still being written
while the page was read is older than the page and was not on it. Counting also
leaves no clocks to agree, and makes every other gap harmless: a change between
the render and the connection, a phone that was locked, a server that
restarted. The first message after any of them has the right number.

- **The reader's own changes are never counted**, wherever they made them:
  another tab, an entry queued offline and sent later, an API key, an
  assistant. For a guest, that is their place in the group.
- Overview, People and Activity count every line Activity would list. A
  person's page, Settle up and Statistics count what can move a figure or a
  name on them, so a reminder somebody sent offers nothing there. The
  transactions count that and the recurring rules, which have a row there.
- A mark belongs to a render. Whatever renders the page again, the button or
  the reader's own next change, brings a new mark, and the count for the old
  one goes in the same paint. A native client gets one with each read of the
  group ([mobile-api.md](mobile-api.md#hearing-of-changes)).
- A mark carries a short hash of its reader, and is refused from anybody else.
  A hash and not the account's id, because the mark is in the stream's address
  and proxies log addresses. A guest can take their seat into an account in
  another tab, and what they did as a guest would then be offered to them as
  somebody else's. The page left open says nothing more until it is rendered
  for whoever is there now.

The entry drawer covers the page and the button waits behind it. An entry's own
page has none: saving over somebody else's change is already refused there.

## Entries being written

Two people come back from dinner and both enter it. So while somebody has the
entry form open, the rest of the group sees it:

- a pill over the group's pages: "Grace is adding an expense", and then
  "Dinner at Ramiro · €64.00" once she stops typing. It opens on who paid and
  how it is split;
- a line in the entry form of whoever is typing the same thing: "Grace is adding
  this too", which becomes "Grace just added this" with a link to it. The rule
  is the one for similar entries (`duplicate-note.ts`); for a repayment it is
  the same two people;
- "Grace is editing" on the row and on the page of an entry somebody has open to
  change, and in the form of anybody else who opens it too.

None of it stops a save, and none of it is money: these amounts are in no balance
and take none of the colours of one.

**What is said.** Adding says what is in the form. Editing says only which entry:
half a change to a saved figure would be taken for the figure. Notes, files and
the receipt itself are never sent.

**When.** The name as the form opens, the contents 1.2 seconds after the last
key. A repayment opens with a debt already filled in for whoever came to look, so
it says nothing until something is changed. After two minutes without a key the
form takes it all back.

**Where it is kept.** One row per open form in `live_entries`, written by
`PUT /api/groups/:id/live/entries` (`src/modules/live/entries.ts`), and believed
for 60 seconds. The form says it again every twenty, so a phone whose battery
died stops being mentioned within a minute. A form that is closed or saved says
so. Each message carries a higher number than the last, so one that arrives late
cannot undo a newer one. Rows out of time are deleted at the next write, and every night. A backup of
the database taken in that minute has the row in it.

The stream sends the whole list, as the event `entries`, when it opens, at every
notice for the group and every 25 seconds. A reader never sees their own forms,
from another device either.

**Who shares.** Everybody, until they turn off "Show my groups what I am adding"
under Settings, Account. The server holds them to it whatever a form sends. A
guest has no account to keep that choice in, and shares.

The last thing a form says is often said while its page goes away, and what goes
through a service worker is lost when the page is gone. So the worker asks the
browser to route that one address around it (`addRoutes` in `src/app/sw.ts`).
In a browser that has no such thing it may take the full minute.

## Who may listen

Whoever may read the group, by the same `authorizeGroup` as the page, guests
included. The stream keeps the cookies it was opened with and asks again, from
the session on, every time it says something: at every change and every 25
seconds. Somebody taken out of the group, a revoked link or an ended session
closes it then. API keys are refused; a script reads
`/api/groups/:id/activity`.

One person may hold ten streams and one process five hundred
(`LIVE_LIMITS`). A stream ends after fifteen minutes and the page opens
another. A server told to stop ends them all at once and opens no more, so that
none of them holds up its exit.

## In the browser

`src/lib/live/listen.ts` holds a stream only while the page is visible and
online. A stream that fails is tried again after two seconds, then four, up to
every five minutes. One that has gone silent for a minute counts as failed,
however long it was open. The wait is remembered from one screen to the next,
though a new page always gets a try of its own within half a minute, since what
was refused may have been the old page's mark. The service worker leaves the
address alone. Nothing is said on screen either way.

An entry's own page and the entry form have no mark and are offered no changes,
and still want to know who else is at it. They open a stream without one, which
carries entries only. `LiveGroupProvider` sees to it that a page never holds two.

## Where it does not work, or not at once

- **A proxy that holds responses back.** See
  [the live connection](self-hosting.md#the-live-connection).
- **A pooler in transaction mode** does not pass `LISTEN` on. The count is
  still taken every 25 seconds.
- **A demo** (`DEMO_MODE`) has a database per visitor, in memory. Its pages
  carry no mark and ask for nothing. Nobody else is in there to be writing
  anything.
- **Offline**, an entry being written is seen by nobody and sees nobody.
- **More than five minutes between a change's row and its commit.** The mark
  looks back that far for changes still being written. It takes milliseconds,
  and a transaction left idle is ended after one minute.
