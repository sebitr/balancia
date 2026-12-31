# Notifications

Balancia tells people when something happens to money they are part of. There
are three surfaces, and the first needs no configuring:

- **In the app** — a bell in the header with an unread count, and
  `/notifications`. Works out of the box, always.
- **Push** — the same message on a phone or laptop with Balancia closed.
  Needs a VAPID key pair; see [environment.md](environment.md#push-notifications-optional).
- **Email** — only for what asks something of the reader, and only while it
  stays unread. Needs SMTP; see [Emailed while it waits](#emailed-while-it-waits).

## What raises one

| Event                                          | Who is told                                        |
| ---------------------------------------------- | -------------------------------------------------- |
| An expense is added, edited or deleted         | Everyone who paid for it or owes a share of it     |
| A repayment is recorded, changed or deleted    | The two people it is between                       |
| A recurring expense is generated               | Everyone in the generated split                    |
| A recurring expense stops: somebody in it left | Whoever set it up, or the owner, once              |
| An import finishes                             | The person who started it                          |
| Somebody comments on an expense or income      | Everyone in it, and whoever is named or replied to |
| Somebody picks you from a group you share      | You: a request to take a seat, Accept/Not me       |
| You answer such a request with Not me          | Whoever sent it, if they are still in the group    |
| An owner makes a copy of an earlier version    | Each member of the group still in it: a request    |

A date a recurring expense skips because somebody in it has left the group is
told once, not every month, and once more if an edit leaves it stopped. See
`tellItStopped` in `src/modules/recurring/service.ts`.

Three rules apply to all of them, with one exception to the second: a comment
also tells whoever it names or answers ([comments.md](comments.md#who-is-told)).

1. **Nobody is told about their own action.** The actor is removed from the
   audience before anything is written.
2. **Only people the change touches.** Being in the group is not enough — a
   dinner you have no share of does not notify you. An edit notifies the people
   in the _old_ split as well as the new one, so being dropped from a split is
   something you hear about.
3. **Only accounts.** A guest is a link holder with nothing stored to reach
   them by, so a participant with no linked user is silently not a recipient.

The recurring row is the only one nobody set off, and so the only one whose
_hour_ is a decision. It is **09:00 in the group's own timezone**, not the
moment the calendar turns over: it was midnight once, and a monthly rent woke
the flat it was split between on the first of every month. The reasoning is
written out at `GENERATION_HOUR` in `src/modules/recurring/schedule.ts`. There
is no per-group setting for it, because nobody has asked to choose.

The exception is the moment a series is saved. Whatever of it has already come
due — today's, and any dates from a start in the past — is generated in the
same request, so the person saving it sees the entry at once rather than at the
next hourly run. That is somebody adding an expense, not the schedule acting
alone: it notifies the rest of the split straight away, whatever the hour, and
leaves the person saving it out, as rule 1 says. See `setUpRecurringExpense`
in `src/modules/recurring/service.ts`.

Each person has six switches (expenses, repayments, reminders, recurring,
imports, comments) and can quieten a group — either **muted**, which lasts until it is undone, or
**snoozed for 24 hours**, which wears off on its own. Both are the same row in
`notification_group_mutes`, and `snoozed_until` is the whole of the difference:
null is a mute, a timestamp is a snooze, and a timestamp that has passed
suppresses nothing (nothing sweeps them; the row is simply spent).

Switches and quiet alike suppress the notification at the point it would be
written, rather than hiding one that already exists — so a quietened group
leaves nothing behind to read later, and nothing accumulates for the moment a
snooze lifts. The settings screen lists only the mutes: a decision that undoes
itself tomorrow morning does not belong beside a switch.

### A request to take a seat

Adding a person on the People screen, in an entry's split or on the new-group
sheet offers "From your groups": people the reader shares an open group with
now (`src/modules/groups/known-people.ts`, and
[design/people-across-groups.md](design/people-across-groups.md) §4 C). Picking
a guest adds a name and notifies nobody. Picking an account holder, which is
the owner's to do, makes the seat at once — expenses can name it straight away — and writes an
`invitation.received` notification to that account. The seat is theirs only
when they press **Accept**; **Not me** leaves it a plain name in the group and
writes `invitation.declined` to whoever asked.

A group's owner can send the same request about a guest seat that is already
in the group (§4 D2): "Link to an account" on the seat's row opens the same
list, and the account picked is asked "Ada asks if you are Ben in Flat". It is
the same notification and the same card, with those words instead of "added
you", and Accept and Not me do what they do above. The guest keeps their
personal link until Accept, which retires it with every session spent from it;
Not me leaves it working. Withdrawing the request, from the toast's Undo or
the row, takes only the request.

An owner who makes a copy of an earlier version of a group (frame S5 of
[design/group-snapshots.md](design/group-snapshots.md)) sends the same request
to every member of the original who is still in it and holds a place in the
version: "Ada made a copy of Ski trip as on 3 March. Take your place as Ben?"
It is the D2 request — `existing_seat`, with the original's name and the day
in `guest_invitations.copy_of` and in the payload — so Accept links the
account to its place in the copy and Not me leaves the name and tells the
owner, as above. One difference: these are pushed at once, not by the sweep.
The copy has no Undo on the owner's screen, so there is nothing to wait for.

Four things set these two apart from every other row:

- **The request on screen is read from the invitation, not from the
  notification.** The inbox draws a "Waiting for your answer" card for every
  live request (`listSeatRequests`), with Accept and Not me on it, and leaves the
  notification row out of the list below: that row exists for the badge and the
  lock screen. A request that has gone by any road — withdrawn with Undo, the
  seat removed, a personal link made over it — takes its row with it, so the
  badge never counts something with no card.
- **No money before Accept.** The card and the push say the group, who asked
  and the seat's name. A request can reach the wrong account, and a group's
  balances are not a stranger's to read; the balance is on the group's own
  screens once the reader is in it.
- **No switch.** Both are the `invitations` category, which has no toggle in
  settings: switching it off would take away the only way to answer. A muted
  group still mutes the answer to a request sent from it.
- **Pushed by the sweep, not at once.** Both gestures that write one carry an
  Undo for eight seconds, and an undone request or an undone Not me deletes its
  row. So neither is handed to the queue when it is written; the sweep pushes
  it once it is two minutes old (`SWEEP_DELAY_MS`), which is the next five-minute
  run after that. The in-app card and badge are immediate.

The native client's `/api/notifications` leaves both kinds out, list and
unread count alike, so an app that predates them cannot fail on a kind it does
not know. The requests themselves reach it as `/api/seat-requests`, with Accept,
Not me and its Undo beside it — see
[mobile-api.md](mobile-api.md#requests-to-take-a-seat).

### A request to merge two places

Merging a guest place into an account's own place in the same group
([design/people-across-groups.md](design/people-across-groups.md) §10) asks
somebody else in two cases, and each has a kind of its own — never the seat
request above, which refuses, on purpose, a request into a group the reader
already has a place in:

- **`merge.requested`** — an owner started the merge from the People page,
  and the account holder is asked. "Ada asks if Benji is also you in Flat",
  with **Accept** and **Keep both**.
- **`merge.confirm_requested`** — the account holder started a merge with a
  conflict (an expense, recurring expense or repayment both places are in),
  and every owner of the group is asked. "Ben asks to merge Benji into their
  place", with **Merge them** and **Keep both**.

They behave like the seat requests in what a reader sees:

- **The card is the notification.** The inbox draws a card for every merge
  waiting for the reader (`listWaitingMerges`), with the same preview as the
  merge's own page — both places, the kept place's balance before and after,
  and what moves — and leaves the row out of the list below. Unlike a seat
  request it shows money: both people asked are already in the group and can
  read its balances anyway.
- **Gone when it is answered.** Merging or Keep both takes the row with it
  (`retireMergeRequestNotifications`), and so does the reader leaving the
  group (`retireMergeRequestsOf`): only somebody in the group is asked, and
  only they can answer. Keep both carries an Undo, which asks the same question
  again.
- **No switch.** Both are the `invitations` category.
- **Pushed at once.** The person asking has no Undo to wait for, so the push is
  handed to the queue when the request commits. A request put back by Keep
  both's Undo is pushed by the sweep instead.
- **No account id in the payload.** It holds the group's name and the two
  places' names; the asker is the notification's actor label, which is their
  name in the group.

A merge that finishes on one press writes no notification. A finished merge
appears in the group's activity as `participant.merged`, and an undone one as
`participant.merge_undone`; the line carries Undo for 30 days, for the two who
agreed to it and nobody else, and only while they are in the group, the person
whose places they were is too, and the group is not archived.

The native client's `/api/notifications` leaves both kinds out, list and
unread count alike, as it once did the seat requests; the mobile API has no
merge endpoints yet ([mobile-api.md](mobile-api.md)).

## The inbox

`/notifications` groups what it has rather than listing it flat.

- **Day sections.** Today, Yesterday, Earlier, decided on the server in the
  reader's own time zone (`day.ts`) and sent down with each row — computed in
  the browser it would be read off a second clock, and a list drawn at ten past
  midnight would hydrate into different headings than the ones already on
  screen.
- **Filters.** All / Unread / Reminders, with counts. A quietened group and a
  row swiped away drop out of every count, or the badge could not be cleared.
- **Group chips** print once per run of consecutive rows from one group. A
  reminder card ends the run.
- **Bursts.** Consecutive rows about one entity _by one person_ fold into
  "{actor} made {n} changes to {description}". One person, because the sentence
  names one — two people editing the same expense stay two rows.
- **Repeated edits stay one unread line.** An edit replaces the unread "edited"
  line the same person already left about that entry, so four corrections to a
  dinner are one thing to read, worded as the latest. Once a line has been read,
  the next edit is a new one. "Added" and "deleted" are never replaced.
- **Undoing a deletion takes its line back** from every inbox, read or not, and
  sends nothing in its place. A push that has already left cannot be recalled.
  Activity keeps both the deletion and the restoration.
- **Mark all as read** covers what was there when the list was read, including
  what the page had no room for. Something that arrived since stays unread.
- **Imports** sink to the foot of their day; two or more in a day become one
  expandable count. They are receipts for something the reader started, not
  news.
- **Reminders** are cards with the sender's own words and two actions, Settle
  up and Copy link.
- **The archive** is the read half older than 30 days, behind a footer on the
  All filter. Unread rows never archive, however old: nobody has looked at
  them. It is a separate query, so an old read row cannot spend one of the
  fifty the inbox asks for.

Swiping a row left dismisses it **for as long as the list is on screen**. There
is no column behind it — a notification is a record of something that happened,
and the reader is clearing their view rather than editing history — so it comes
back on the next load. Every row is a real button, the swipe has a Dismiss
button beside it for anyone who is not holding a phone, and unread state is in
the accessible name as well as in the dot.

The wording of a row comes from `renderNotification` like everything else, but
in two halves: `sentence` (actor, verb, object) and `amount`, so the inbox can
right-align the figures into a column that can be read down. `body` is the two
joined, and that is what a push message sends — one wording, two shapes.

## How it is delivered

```
   change commits                         worker
        │                                    │
        ├─ notifications row ────────────────┼──► claim (pushed_at)
        │  (same transaction)                │        │
        │                                    │        ├─► encrypt (RFC 8291)
        └─ enqueue notifications.deliver ────┘        └─► POST to push service
                    │
           (missed?) └──► notifications.sweep, every 5 minutes
```

The row is written **inside the transaction that made the change**, exactly
like an activity event. The inbox therefore cannot announce an expense that was
rolled back.

Push is sent **after** that transaction commits, from the worker, because it is
a network call to a third party and must not run inside a transaction. If the
enqueue fails — the queue is down, the process died — the sweep finds the row
by its null `pushed_at` and delivers it. Both paths claim a row with the same
`UPDATE … WHERE pushed_at IS NULL`, so a notification is pushed at most once no
matter how many runs race for it. Anything older than an hour is stamped
without being sent: it is still in the inbox, but a card about this morning's
coffee arriving tonight is noise.

Delivery runs from the background jobs, which the app container runs itself
unless an operator moved them into a worker container. Either way it works; the
one state where nothing is pushed is `RUN_WORKER_IN_WEB=false` with no worker
service, which [environment.md](environment.md#background-jobs) describes.

## Emailed while it waits

Somebody without push only finds out that they were asked something by opening
the app. So what asks something of its reader is also emailed, if they have not
read it: a reminder, a request to take a seat, the two merge requests, and a
comment that names them or answers theirs (`EMAILED_TYPES` in `types.ts`). An
expense, a repayment, a recurring entry, an import, any other comment or a "Not
me" is news, and news keeps.

- **After ten minutes, unread.** Somebody using the app is not written to about
  what is on their screen, nor about a gesture its author has undone. Looking
  at the inbox is not reading: a request left unanswered there is still unread,
  as its badge says, and is emailed once.
- **Still true.** A request is checked against the lists the inbox draws its
  cards from (`listSeatRequests`, `listWaitingMerges`), so one that was
  answered, withdrawn or has run out is left out. A reminder is left out once
  its reader has left the group or no longer owes the person who sent it, even
  if they owe somebody else there, or the group is archived. A comment is left
  out once it or its entry was deleted.
  So is anything from a group since muted or snoozed, and a reminder
  or a comment once its own switch is off.
- **One email for everything that waits, and one an hour at most.** What comes
  within the hour is sent when it is up, if it is still unread then. Each
  notification is emailed once. A merge request put back by the Undo on "Keep
  both" is not emailed again: whoever declined it has seen it, and the others
  were told the first time.
- **Only to an address somebody has proved they read**, never to a disabled
  account, and never from a demo.
- **One switch**, "Also by email" on the notifications screen, on until it is
  turned off. It covers every kind above and changes nothing about the inbox or
  push. It is not shown where the server has no SMTP. What was held back while
  it was off is not sent when it is turned on again.

`notifications.email` runs every five minutes, so an email leaves ten to fifteen
minutes after the notification was written. `email_due_at` on the row is when
that is, and null is "nothing to send": sent, dropped, or from before this
existed. A run takes one person at a time, claims everything due for them under
a lock on their account, moves `users.notification_emails_after` an hour on, and
only then sends, so two processes cannot write to one person twice. A process
that dies in the middle of a send loses that email, and the inbox still has the
notification.

A send that fails is tried again after as long as the notification has already
waited, so the gaps double, from ten minutes up to two hours; when it is a day
old it is given up on. A mail server that takes a message and is too slow to
say so looks like one that failed, and then a second copy can arrive.

A reminder reaches the inbox at all only when its reader has a device
subscribed to push: to everybody else the sender hands it over themselves, from
their phone's share sheet (`listRemindRecipients`). So the email is a second
chance for a reminder whose push was missed, and never the only way one arrives.

One notification that cannot be put into words is logged by its id and left
out, and its reader still gets the others.

What the email says is in [emails.md](emails.md#what-waits-for-somebody).

## Whose language

A push and an email are written with nobody's browser to ask, so the language
is worked out (`readerLocale` in `src/i18n/emails.ts`): the one the reader
chose, else the one the app was last shown to them in, else English.

The second is `users.last_shown_locale`. Most people never choose, and read
Balancia in the language their browser asks for. Every sign-in and sign-up notes
that language there, in `createSession`, which all of them go through. The
choice, `users.locale`, is left alone: empty means "follow the device", and
must go on meaning it.

Somebody who was already signed in when this arrived has nothing noted, and is
written to in English until they next sign in or choose a language, which can
be as long as a session lasts, thirty days. The same goes for a browser whose
language is changed in the middle of a session.

## Privacy

A push message cannot be delivered by your own server. Browsers only accept
push from the service their vendor runs — Google's for Chrome, Mozilla's for
Firefox, Apple's for Safari — so enabling push means those services see that a
message went to a given device, and when.

They do not see _what_. Every payload is encrypted end to end with the
subscription's own key under RFC 8291, using a fresh ephemeral key and salt per
message; the push service relays ciphertext. The VAPID token identifies this
instance to the push service and carries three claims — the service's own
origin, an expiry and the operator's contact address — and nothing about the
recipient. The endpoint is never logged.

Leave the keys unset and Balancia contacts nobody; people still get every
notification inside the app.

## A device that changes hands

A push subscription belongs to the browser, not to the session. Left alone, it
outlives a sign-out: the account that turned push on keeps receiving its
expenses, amounts and names on the lock screen of a phone somebody else is now
using.

So signing out on the web turns push off for that browser, in two steps and in
this order:

1. **The server forgets the subscription.** The request that ends the session,
   `DELETE /api/auth/session`, carries this browser's endpoint, so it is done
   as the signed-in account and only if the session really ended. A sign-out
   that fails leaves push on.
2. **The browser unsubscribes**, which kills the endpoint at the push service.
   This is the step that actually stops the messages: if the first one failed,
   the next send to that endpoint is answered 404 or 410 and the row is
   deleted then, as any gone subscription is.

Deleting an account does the same, except that the account's rows have already
gone with it and only the browser's half has anything left to do.

The next person to sign in on the device finds push off and can turn it on for
themselves. The switch reads the browser's own subscription each time the
screen opens, never a remembered flag, and asks the server whether it still has
that device (`POST /api/push/subscriptions/known`). The permission is still
granted, so it is one tap.

**Taking an account back forgets every device.** A password reset, a confirmed
change of address and the first proof of an address all end push everywhere: a
row does not say which session made it, so there is no telling the owner's phone
from one that had the account for a minute. The owner finds the switch off and
turns it on again, once a device.

**Why the browser does it, and not the server.** A subscription row records the
account, the endpoint and a user-agent label, and no session. When a session
ends, the server cannot tell which of the account's devices is the one
signing out, and deleting all of them would silence the account's other phones.
Only the browser knows its own endpoint.

**What this does not cover.** A session that ends some other way — it expires,
or a password change ends it from another device — does not unsubscribe anything, because no
page on the device is running to do it. The subscription stays with the old
account until somebody signs out on that device or turns push on there for
themselves; turning it on moves the row to the new account, since a
subscription is keyed on its endpoint.

## Implementation

- `src/lib/push/encrypt.ts` — RFC 8291 payload encryption over the `aes128gcm`
  content coding of RFC 8188.
- `src/lib/push/vapid.ts` — RFC 8292 ES256 tokens, cached per push service.
- `src/lib/push/send.ts` — one HTTP request, and the four answers that change
  what the caller does next (sent / expired / retry / failed).
- `src/modules/notifications/` — audience rules (`events.ts`), writes and
  reads (`service.ts`), the shared renderer (`render.ts`), day bucketing
  (`day.ts`), push delivery (`delivery.ts`) and the emails about what waits
  (`waiting-emails.ts`, with their sentences in `waiting-line.ts`).
- `src/components/notifications/` — the inbox. `grouping.ts` holds the
  sectioning, chip dedupe, burst folding and import digesting as pure
  functions over the rows the server rendered, which is why all of it is
  tested as arithmetic rather than by driving a list with a pointer.
  `use-push-subscription.ts` is the push switch, and `unsubscribe-device.ts`
  is what sign-out does to push.

The renderer is shared deliberately: the card on a lock screen and the row in
the inbox are produced by the same function, so they cannot word the same event
differently. Payloads store facts, never sentences, so a notification is
written in the reader's language at the moment it is read — or, for push, in
the recipient's language rather than the actor's ([Whose language](#whose-language)).

A subscription the push service reports as gone (404/410) is deleted rather
than retried; one that keeps failing temporarily is retired after ten
consecutive failures.

The endpoint is chosen by the browser, which is to say by whoever is signed in,
so the server at the other end is not trusted to behave. Each send has ten
seconds, reply included, and one that runs out counts as a temporary failure;
of a rejection's body only the first few hundred bytes are read, for the log. An
endpoint inside the network — loopback, a private or link-local range, the
cloud metadata address, multicast, or any of those written as IPv6, NAT64
included, and the site-local, 6to4 and Teredo ranges — is refused when the subscription is saved and again before every
send (`src/lib/security/internal-hosts.ts`).
