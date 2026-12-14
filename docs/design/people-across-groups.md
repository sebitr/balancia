# The same people in several groups: design brief

Status: **brief, not yet drawn.** Raised in
[#540](https://github.com/sebitr/balancia/issues/540). The four `todo/next/`
items that point here are built from this page, one pull request each, in the
order of §5. When the boards exist in Claude Design, put their link on the
line below and give every frame a code (A1, B3 …) for this page to cite.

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
   it: account holders who are active participants of a group you are an
   active participant of. Not guests (they have no identity beyond their
   group), not people from groups either of you has left, not anyone found by
   searching the server.
5. **Balances are never added across groups or across currencies.** A person
   view lists them; settling up stays inside each group.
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
settle screen. Account holders only.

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

§4 E is `todo/someday/person-across-groups.md`.

## 6. What not to do

- Do not attach an account in `addParticipant` because an email matches.
- Do not merge two seats in one group here; that is
  `todo/next/merge-guest-on-invite.md`, with its own ask-first rules.
- Do not suggest people by name similarity across groups, and do not offer a
  server-wide search for people.
- Do not add a cross-group total that adds currencies or groups together.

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
  member still adds a plain name.
