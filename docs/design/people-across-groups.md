# The same people in several groups: design brief

Status: **A to D drawn and built** (#544, #545, #548, #549); **E drawn again and
built for people with an account (§12)**, with rule 5 changed for it; **F, merging two places in one group (§10), approved 2026-12-14.** Raised in
[#540](https://github.com/sebitr/balancia/issues/540). Each step was built
from this page, one pull request each, in the order of §5, and every frame has
a code (A1, B3 …) for this page to cite.

Design: https://claude.ai/artifact/5qPnYsgKeWQqhrZ2tUWbwt (private; ask the
owner to share it). Five boards, A to E, 29 frames; codes as in §4. Drawn
2026-12-14, approved the same day with the answers in §8.

Prompts for the design agent and the implementation agents:
`people-across-groups-agents.md`, beside this page.

## 1. The problem, in the reader's words

"The same four people are in my flat, my ski trip and my birthday dinner. I
retype them every time, I can't tell whether Ben-in-the-flat is Ben-on-the-trip,
and Ben, who has no account, loses the flat as soon as he opens the trip link."

## 2. How it works today

Read the code before drawing anything; each of these is deliberate, and the
comment beside it says why.

- **A participant belongs to one group.** The same human is a separate row in
  every group (`participants`, `src/lib/db/schema/groups.ts`). The only thing
  that ties rows together is `participants.userId`, set when the seat belongs
  to an account. #516/#517 already key avatar colours by account for exactly
  that reason (`src/modules/groups/face-hues.ts`), and send only hue numbers to
  the browser, never another person's account id.
- **Adding a person writes a name and an email, nothing else**
  (`addParticipant`, `src/modules/groups/service.ts`). It never attaches an
  account, even when the email matches one. Two places call it: the People
  page's `src/components/members/add-person-row.tsx` and the inline "new
  person" in `src/components/entries/add-entry-form.tsx`; §4 C covers both.
- **Only the account holder links a seat to their account**: by taking an
  unclaimed name when they join (`claimMember`), by making a new seat
  (`createMember`), or by redeeming their personal invitation
  (`redeemInvitationAs`). The name matching on join is conservative on purpose
  (`src/modules/join/matching.ts`).
- **A guest session is one seat in one group**
  (`src/lib/security/guest-session.ts`: "There is no path from a guest session
  to any other group"), and the `balancia_guest` cookie holds one token. A
  second guest link opened in the same browser replaces the first.
- **Claiming on sign-in links exactly the seat behind the cookie**
  (`claimGuestSession`, `src/modules/guests/service.ts`). If the account is
  already in that group the claim is skipped silently (`conflict`).

## 3. Rules every screen keeps

1. **Nobody's history is attached to an account without that account's owner
   pressing a button.** Not by an admin, not by a matching email, not by a
   matching name. A wrong link hands one person's expenses to another and is
   the one mistake in this app that cannot be undone cleanly
   (`todo/next/merge-guest-on-invite.md`).
2. **Show what will move before it moves.** Group, seat name, balance in each
   currency, number of entries. Nothing is written until Confirm. Each row can
   be left out. A row that cannot be linked is shown, disabled, with the reason
   in words ("You're already Ada in this group").
3. **Holding the link is proof of the seat.** A device that holds a guest link
   for a seat may claim it; nothing else may.
4. **Suggest only people you share a group with now**, whether or not you own
   it: active participants of a group you are an active participant of. Not
   people from groups either of you has left, not anyone found by searching
   the server. Guests were left out until #592; §11 says how they are offered.
5. **Two currencies are never added together, and a sum across groups never
   stands alone.** One person's figures in one currency may be shown as a
   total, above the list of groups it is made of. Settling up stays inside each
   group. Until 2026-12-29 this said "never added across groups" outright; the
   owner changed it for §12, since Home already totals a reader's own balance
   that way.
6. **No account id reaches the browser for anyone but the reader**, as with
   face hues. A suggestion carries an opaque handle the server resolves.
7. The money colours, the type scale, the 16px fields on a phone and the "a
   control that flicks back says it for itself" rule in `AGENTS.md` all apply.

## 4. Screens to draw

Draw each at 390 and 1280, light and dark, French and English (French runs
longer). Use the existing patterns in `design-system/src/pages/patterns/`
(`join.html`, `member-page.html`, `your-groups.html`, `new-group.html`) before
inventing anything.

**A. A guest with several groups on one device.**
A1 the guest's home: "Your groups on this device", one card per group with the
seat name, the balance chips and "Open". A2 opening a second guest link while
one is held: it is added, not swapped, with no question asked. A3 removing a
group from this device (the link still works elsewhere). A4 the empty and the
single-group states (single group opens straight into the group, as today).

Built as drawn, by the owner's ruling of 2026-12-14 over two comments that
said a guest has nowhere to go: A2's back chevron and A1's desktop "On this
device" rail, both only when the device holds two or more groups. One part was
kept as it was: a guest link still lands on `/invite` first, which
`join/[token]/route.ts` calls "the first thing the guest sees", and A2's toast
is shown there.

**B. Making an account while holding guest seats.**
B1 after sign-up or sign-in: "Bring your groups into your account", a checklist
of every seat the device holds, each with group, seat name, balance per
currency and number of entries, ticked by default. B2 a row that cannot come
(already in that group) disabled with its reason. B3 the confirmation and the
landing on Home with the groups present. B4 an instance with SMTP on, where the
account is not usable until the address is verified: the seats wait and the
checklist appears after verification.

Built as drawn, with three choices the boards left open. A device holding a
single seat gets the checklist too: rule 1 is about who presses the button,
not how many rows there are, and a browser somebody else signs in on is the
case it exists for. The flow's personal invitation shows it as a screen
between the name and "You're in"; every other sign-in raises a flag that
makes Home open on `/bring-groups`. Confirming one group lands on its
`/register/done` receipt, which also says the old link is retired; several
land on Home with B3's toast.

**C. Adding a person you already know.**
C1 the add-person field with a "From your groups" section under what is typed:
name, the face in its hue, and "in Flat, Ski trip" as the reason it is offered.
Typing narrows it; a new name is still one press away. C2 after picking: the
seat exists at once, shown as "Invited · waiting for Blaise", and expenses can
already be added against it. C3 the invited person's notification: "Ada added
you to Ski trip" with **Accept** and **Not me**. C4 after Accept: the seat is
theirs, the group is on their Home. C5 after Not me: the seat stays as a plain
name in the group, and the inviter is told. C6 a new group (`new-group.html`)
using the same picker for its first people.

**D. Linking older guest seats to an account.**
D1 "We found you in 2 other groups": seats whose stored email equals the
account's verified address, in the B1 checklist. D2 from a group, an owner
(a request is a way in, and who is let in is the owner's alone; §9) on a guest
seat's row: "Ask someone to take this place",
which opens the C1 "From your groups" picker so the member chooses whose
account to ask, and sends that account the C3 request. The app never guesses
the account from the seat's name (§6), and never links outright. D3 what the requested person
sees, the same preview as B1.

Built as drawn, with the choices the boards left open. D1's rows sit in the
B1 checklist under their own heading, "Added with your address", and start
**unticked**: a link the device holds is the guest's own proof, an address is
only what somebody typed. They are offered at every sign-in, the
confirmation link included, and not again on Home once answered; an address
that is not verified finds nothing, which on an instance without SMTP is
every password account. A group where the device holds a seat, where the
account already has a place, or where two seats carry the address offers no
row. D2 is the open row's "Link to an account", owners only (§9), a radio
list then a button that names who is asked; its footnote says the balance
comes after Accept, not before as the board's line has it (§8, answer 7).
The seat's personal link stays live until Accept.

**E. Optional, later: one person across groups.**
E1 a person page reached from a face: one row per shared group, the balance in
each currency, never a total across currencies, each row opening that group's
settle screen. Account holders only. Replaced by §12.

## 5. Order of work (one pull request each)

1. `guests-several-groups`: §4 A. The cookie holds a short list of guest
   sessions; nothing changes on the server's side of a seat.
2. `claim-all-guest-seats`: §4 B. `claimGuestSession` takes the list and
   returns one outcome per seat; the checklist replaces the silent claim.
3. `add-known-person`: §4 C. Needs the invitation to name the account it is
   for (a column on `guest_invitations` or a sibling table) and an in-app
   delivery; the accept path is `redeemInvitationAs`.
4. `link-guest-seats-by-email`: §4 D. Verified address only; the admin side
   only ever sends a request.

§4 E became §12.

## 6. What not to do

- Do not attach an account in `addParticipant` because an email matches.
- Do not merge two seats in one group in steps 1–4. Merging is §10, its own
  step, with its own rules.
- Do not suggest people by name similarity across groups, and do not offer a
  server-wide search for people.
- Do not add two currencies together, and do not show a total across groups
  without the groups it is made of (rule 5).
- Do not offer one button for a total. A repayment is an entry in one group.

## 7. Docs to change with each step

`docs/faq.md` ("Does everyone in a group need an account?") and `SECURITY.md`
(guest access) describe a guest as one seat in one group; steps 1, 2 and 4
change that. `docs/notifications.md` gains the C3 notification in step 3.

## 8. Open questions from the drawing

Each was drawn the first way. **Answered by the owner on 2026-12-14:** the
first way for every question except 1 and 7, which go the other way:

- **1 →** removing a group from the device is a toast with Undo alone, no
  confirm sheet; the link still works, so nothing is lost.
- **7 →** the request shows the group's name and who sent it, and the balance
  only after Accept: a request sent to the wrong account must not show another
  group's money. This covers D3 too, which is the same request sent from
  D2. D1 keeps its balances: that offer goes only to the verified owner of
  the stored address.

Where a board still shows the first way on 1 or 7, this section wins.

1. **A3, removing a group from this device:** a confirm sheet, then a toast
   with Undo — or the toast with Undo alone.
2. **A2, opening another guest link:** added without asking, with a toast that
   names the groups already on the device — or a prompt before adding.
3. **B4, an account that must confirm its email first:** the checklist appears
   only on the device holding the guest places, once confirmed and signed in
   there — or on any device.
4. **B2, a place that cannot come into the account:** it stays on the device as
   a guest place — or the two are merged, which §6 rules out here.
5. **C1, the add-person field:** Email and "Then" appear only for a new name,
   and picking an account skips the personal-link choice — or always shown.
6. **C2, after picking someone:** a toast with Undo — or none, as the row
   itself shows "Invited".
7. **C3, the request:** the balance is shown before Accept — or only after.
8. **D2, asking someone to take a guest place:** the C1 picker, so the member
   chooses the account — the alternative, matching by name, is ruled out by §6.

In French, "Invited" is "Invitation envoyée", because "Invité" already means
Guest in the catalogue. The 52 new strings, English and French, are on the
canvas note at the foot of board D.

## 9. Rulings made while building

Where an agent found a comment in the code arguing against a board, it stopped
and asked. The owner's answers, 2026-12-14:

- **Only owners are offered the picker** (step 3, and D2 in step 4).
  `MEMBER_PERMISSIONS` in `src/lib/security/authorization.ts` keeps letting
  people in as the owner's alone, the same as sending a personal link. A
  member still adds a plain name — and, since #592, picks a guest (§11), which
  is the same thing.

## 10. Merging two places in one group (board F)

Design: https://claude.ai/artifact/WyyABnTVQDsaxiCd1g1nKD (private; a board
of its own, so the approved A–E boards stay as they were). 14 frames, F1–F7,
drawn 2026-12-14 with the owner's answers below.

Added 2026-12-14, at the owner's request, once steps 1–4 had shipped. Item:
`todo/now/merge-two-places-screens.md` (the server side shipped in #562; the
screens are the second half). Everything in §3 still holds; this section
adds what a merge needs on top, because it is the one action in this plan that
changes money, not only who a place belongs to.

### How one person ends up with two places

Flat has Ada, Ben and Chloe. In January Ben opened his guest link and was
added as **Benji**, with no account. In March Ada, not knowing, added Ben's
account from the C1 picker as **Ben**. Flat now shows four places for three
people. B2 shows the row disabled ("You're already Ben in this group"), and
today nothing more happens. The same thing happens when somebody joins with
the group link and makes a new place instead of taking their guest name, or
when an owner types a plain name for somebody who later joins.

A merge keeps one place — the account's — and folds the other into it. Every
row that points at the removed place points at the kept one afterwards; the
removed place's personal link is retired. Fifteen columns in eight tables
point at a place: expense payers and shares, settlements, the `created_by`
and `uploaded_by` columns, recurring expenses, imports, reminders, activity,
guest sessions and invitations, and the group's creator seat.

### Rules a merge keeps

1. **Nobody else's balance moves, in any currency, by a single cent.** The
   server works out every place's balance per currency before and after,
   inside the transaction, and refuses the merge if any other place's figure
   differs. This is the test that matters most.
2. **Shares are added together, never split again.** Where both places are in
   one expense, the kept place gets the sum of both shares (and of both payer
   amounts; one row per expense and place is a unique index). The expense's
   `split_input` is rewritten too, so that editing it later gives the same
   amounts: an equal split between four places becomes shares of 1, 2 and 1
   between three people, not an equal split between three.
3. **Payments between the two places are kept, and say so.** "Benji paid Ben
   CHF 50" becomes a payment between Ben's own two places: still in the list,
   marked as such, changing nobody's balance (it nets to nothing for Ben). A
   payment whose payer and receiver are one place is new to the data, so the
   list, the exports, settle-up and the assistant's tools have to read it
   rightly; nothing in the schema refuses it today.
4. **The account holder's press, and an owner's only when there is a
   conflict.** A conflict is a merge that changes more than whose name is on
   a row: both places in one expense or one recurring expense (their shares
   are added, as with the dinner), or a payment between the two places. A
   merge with neither finishes on the account holder's one press. Where a
   merge starts keeps the wrong-Ben case (example 5) out: the account holder
   starts it only from a guest place their own device holds the link to (§3
   rule 3), and an owner starts it from the People page, after which the
   account holder is asked, through a merge request of its own (the ruling of
   2026-12-15 below). Where the account
   holder is the group's owner, their one press is both.
5. **The preview comes first.** Both places with their names and a choice
   of which name stays (the account's is chosen to begin with), the kept
   place's balance per currency before and after, the number of expenses,
   payments and recurring expenses that move, each payment between the two
   places, whether an owner will be asked and why, and the sentence "Nobody
   else's balance changes."
6. **It can be undone for 30 days.** The merge keeps a record of which rows
   came from which place, the original split inputs, the payments it marked
   and the name it replaced, so Undo restores exactly what was there. Undo is
   refused, with the expense named, if one of the merged expenses has been
   edited since. It takes being in the group as well as having agreed: neither
   somebody who has left it nor an archived group's members can undo, and a
   merge is not undone while the person whose places they were is out of the
   group. After 30 days the record is deleted and the merge stands.
   Restoring a whole group to an earlier day is a different feature, group
   snapshots (`todo/now/group-snapshots-on-server.md`), not this one.
7. **Never automatic, never by name, never across groups, never two
   accounts.** Two places that both belong to accounts are two people; this
   feature does not merge them.

### The numbers to draw with

Use these; they are the examples the owner was shown.

| Dinner, CHF 120 split equally | Before | Re-split (wrong) | Merged |
| ----------------------------- | -----: | ---------------: | -----: |
| Ada                           |     30 |               40 |     30 |
| Benji                         |     30 |                — |      — |
| Ben                           |     30 |               40 |     60 |
| Chloe                         |     30 |               40 |     30 |

| Balance in Flat (CHF) | Before      | After              |
| --------------------- | ----------- | ------------------ |
| Benji                 | owes 40     | —                  |
| Ben                   | is owed 100 | is owed 60         |
| Ada                   | owes 25     | owes 25, unchanged |
| Chloe                 | owes 35     | owes 35, unchanged |

Plus one payment, "Benji paid Ben CHF 50", kept and marked as between Ben's
own places. With the dinner, it makes this merge a conflict, so an owner
confirms it. Draw a second, clean case too: Benji in no expense with Ben and
no payment between them, which finishes on Ben's one press.

Whether Ben should have been charged twice for the dinner is a real question,
but answering it moves Ada's and Chloe's money, so it is an edit to that
expense that they can see, not something the merge decides.

### Frames

F1 where a merge starts: the disabled B2 row gains "This is also me", and on
the People page an owner's menu on a place gains "Merge with…", which lists
only the other places in that group. F2 the preview, with the numbers above.
F3 the other person's request: an owner's confirmation of a merge with a
conflict, or the account holder's acceptance of one an owner started, with
the same preview. F4 done: the People page with one Ben, and a
toast with Undo, which also stays in the activity line. F5 a refusal: Undo
after one of the expenses was edited ("Dinner was changed on 3 March, so this
can't be put back as it was"). F6 the activity line: "Ben merged Benji into
their place, confirmed by Ada". F7 the clean case: no shared expense and no payment
between the two places, where the preview says nobody else is asked and Ben's
one press finishes it.

### Answered by the owner, 2026-12-14

1. **Who confirms:** the account holder alone, unless the merge has a conflict
   (rule 4); then an owner as well.
2. **How long Undo lasts:** 30 days. Longer-lived recovery is group
   snapshots, a separate item.
3. **Payments between the two places:** kept and marked, never deleted
   (rule 3).
4. **Which name stays:** Ben chooses, in the preview.

### Chosen while drawing, for the owner to confirm

- **Who sees Undo:** only the two people who agreed to the merge. Everybody
  else sees the activity line without it. §10 did not say.
- **"Merge with…"** lists a place that has an account as disabled, with the
  reason "Also has an account: two people" (rule 7).
- **F3 shows balances before Accept.** §8 answer 7 does not stop it here: both
  people asked are already in the group and can see its balances anyway.
- ~~**An owner-started merge reaches Ben as a seat request**, the same kind
  (`invitationAsksSeat`) as D2's.~~ Overruled on 2026-12-15, below.
- **The app's words over this page's:** "gets back" and "you are owed" for
  "is owed", "repayment" for "payment"; the phone's menu is the row's panel,
  the desktop's the "…" popover.

### Ruled by the owner, 2026-12-15

**A merge waiting for somebody reaches them as a merge request of its own.**
An owner-started merge reaches the account holder as the notification kind
`merge.requested`, drawn in the inbox as its own card with **Accept** and
**Keep both**. An owner's confirmation of a merge with a conflict is
`merge.confirm_requested`, its own card with **Merge them** (the board's
words for Confirm) and **Keep both**. Neither reuses nor loosens the seat
request: `liveFor` in `src/modules/join/requests.ts` and `requestLinkForSeat`
in `src/modules/groups/known-people.ts` still refuse a request into a group
the reader already has a place in, because that is what a seat request is
for. Both kinds are in the `invitations` category, so there is no switch to
lose them by, and both are left out of `/api/notifications`, as the seat
requests once were ([mobile-api.md](../mobile-api.md)).

### Chosen while building the screens

- **Where the preview lives:** `/groups/<id>/merge`. Opened bare, it is the
  device's own guest place in that group (F1 from B2); the guest place is read
  from the device's cookie on the server, never named by the browser. Opened
  with `?place=&with=`, it is an owner's merge from People.
- **"Merge with…" is on a place that has an account**, since that is the place
  a merge keeps; it lists the group's other places with the account places
  held shut and nothing picked, and opens the preview. It is not offered in an
  archived group, nor to anybody who may not remove people.
- **Keep both says so, with Undo.** The card leaves the screen, so its toast
  carries the Undo (AGENTS.md); Undo puts the same request back.
- **Pushed at once.** Unlike a seat request, asking has no Undo on the asker's
  screen, so the push is handed to the queue when the request is written. A
  request put back with Keep both's Undo is left to the sweep.
- **An owner-started merge into the owner's own place** finishes on the press
  and takes the owner's choice of name, rule 4's "both" case.
- **The preview names no address.** The board shows Ben's email under his
  place; the screens leave it out, as nothing about a merge needs it.

## 11. Picking a guest from another group (#592)

Asked for in [#592](https://github.com/sebitr/balancia/issues/592), approved
by the owner on 2026-12-27. "From your groups" offers guests as well, wherever
it adds somebody: the People screen, an entry's split and the new-group sheet.
"Link to an account" (D2) still lists account holders alone, because a guest
has no account to ask.

- **Picking a guest adds a plain name.** No request, no notification, no
  personal link, and their address is not copied. So it needs
  `manageParticipants` and not the owner's door: a member is offered guests,
  the owner guests and account holders.
- **The two places remember they are one guest.** `participants.guest_key`
  holds the id of the first place, on every place picked from it or from a
  copy of it. Picking writes nothing in the group the guest came from, and the
  link survives that group being deleted.
- **What the link does:** the guest is offered once, with every group they are
  in; they are not offered to a group they already have a place in, and the
  server refuses a second one. A place that was removed does not count, so
  Undo does not use up the pick.
- **What it never does:** attach an account, move an expense or reach the
  browser. It is the word of whoever picked, and rule 1 stands.
- **Names are never compared.** Two guests called Ben are two rows, told apart
  by their groups, until somebody picks one from the other. Guests typed twice
  before this existed stay two.
- **An account wins.** Once one of a guest's places has an account, the account
  is what is offered, since it can answer for itself.

Left for later: offering a guest's other places, unticked, in "Bring your
groups into your account" when one of them is claimed; and a person view for
guests (§12 says what is left of it).

## 12. One person across every group (#540, #708)

Approved by the owner on 2026-12-29, for a reader with an account. The other
person may be a guest.

**On Home**, a switch under the total: **Groups**, as before and still what
Home opens on, and **People**. One row to a person, in Home's own order:
"Needs you", "You're owed", then the people there is nothing to settle with.
The switch is not drawn for a reader alone in their groups.

**On a person's page** (`/people/<a place of theirs>`): the total per currency,
then the groups it comes from, each with its own button to record a repayment.
The person's page inside a group links to it when there is another group to
add.

- **Whose places are one person's.** The account behind them, or the
  `guest_key` of §11. A guest place goes with an account when exactly one
  account holds a place under its key. Never a name. A guest place under the
  reader's own key stays a row: its debt is on the group's books, and leaving
  it out would make the list come to less than the total above it.
- **The figures are each group's settle-up plan**, the lines of it that pass
  between the two. Nothing is worked out again, so a person's page, the group
  and Home cannot disagree. It also means a total can move when somebody else
  adds an expense, and the page says so ("How this is calculated").
- **Both directions are kept.** CHF 42.50 one way and CHF 25 the other is two
  repayments. The page shows the difference as "overall", both sides, and
  which group each repayment is made in. The same amount each way is "CHF 30
  each way", and is under "Needs you".
- **Never "settled up"** for a person. It is "nothing to settle between you":
  what they owe anybody else is not the reader's business.
- **Groups keep their order**, by name. Ordered by amount, recording a
  repayment would move the row under the reader's finger.
- **Somebody who left** is listed while something is open with them.
  **Archived groups** are named on the person's page with no word about money,
  since their books are not read.
- **An address names a place, never an account** (rule 6), and gives a stranger
  the not-found page an unknown id gets.
- **Recording from the page comes back to it.** The entry drawer opens there as
  a route of its own, whose way out is the group; the link says whose page it
  came from in the fragment, as an id and never as an address.

Left for later, because each needs a ruling: a guest saying which of the names
on their device are theirs, and the People view for guests that would follow;
and somebody saying two guests typed twice are the same person.
