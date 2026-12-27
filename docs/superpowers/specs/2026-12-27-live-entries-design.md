# Seeing what somebody is adding or editing, while they do it

Mockups: <https://claude.ai/artifact/65YyWEhWGyVauFq2qcnAHQ> (private).

## Why

Two people leave the same restaurant and both record the dinner. Today the
second learns of the first only after both are saved. The group should show
who is adding an entry right now and what it is, so nobody records it twice,
and who is editing an entry, so nobody edits it over them.

**Goals.** See an entry being added, with its details, before it is saved. See
that an entry is being edited, in the list, on the entry and in the edit form.

**Not goals.** Editing one entry together. Showing half-changed figures. A
history of who typed what. Working offline or in the demo, where there is no
live connection.

**It has failed if** it blocks a save, moves the page under a reader, changes a
balance, or leaves somebody "adding" an entry they closed.

## How much of an unfinished entry is shown

- A. The name only. Most private; does not tell you whether it is the same dinner.
- **B. The name at once, the details once they pause typing. Picked.**
- C. Every keystroke. Half-typed amounts, and far more traffic.

## What people see

- **On the group's screens.** A dashed pill where "1 change. Show it" appears:
  "Grace is adding an expense", then "Dinner at Ramiro · €64.00". Tapping it
  opens a sheet with description, amount, paid by, split, and "Not saved yet, so
  it is in nobody's balance. This goes away if Grace closes the form." Several
  people: stacked faces, "Grace and Blaise are adding". After the save, "1
  change. Show it" takes over.
- **In your own add form.** Under the amount, when yours looks the same: "Grace
  is adding this too · Dinner at Ramiro · €64.00". If they save first: "Grace
  just added this · View". Saving is never blocked.
- **Editing.** "Grace is editing" replaces the row's subtitle, with their face on
  its icon. On the entry: "Grace is editing this. The figures above are the saved
  ones." In your edit form: "Grace is editing this too. If Grace saves first, you
  will be asked to load that version before you save yours."
- **It goes away** at once on save or close, within about a minute if their phone
  drops off, and after two minutes without typing.
- **Privacy.** On by default, with a switch in account settings to stop sharing.

## Motion

Asked for after the mockups: playful, and useful. Every movement says something.

| Moment                  | Movement                                             | What it says           |
| ----------------------- | ---------------------------------------------------- | ---------------------- |
| Somebody starts         | The pill springs up, once                            | Somebody is here       |
| They are still at it    | Three dots hop in turn                               | Live, not a stale line |
| Their details change    | The pencil on their face scribbles; the words swap   | Something is new       |
| Yours looks like theirs | The note opens under the amount, their face leans in | Look here              |
| They saved              | The pencil becomes a check that pops                 | It is recorded         |
| They stopped or closed  | It shrinks away                                      | Gone, and not saved    |

An amount never slides, counts up or bounces: it changes in place with the
short blur the app already uses (`motion-swap`). Only opacity, scale, translate
and rotate move. With reduced motion everything holds still, and nothing is said
by movement alone.

## How it works (my calls)

- A short-lived row per open form (`live_entries`), not messages carrying the
  details: a page that opens mid-typing sees it at once, and every read goes
  through `authorizeGroup`. The database notice still carries identifiers only.
- The form sends to `PUT /api/groups/:id/live/entries`; other pages hear of it on
  the stream they already hold, as a named event. No second connection.
- A row lives 60 seconds past the last word from the form, which speaks every 20.
  Ending a form empties the row's details at once. Expired rows are deleted by
  the next write and by the nightly sweep. A database dump taken in that minute
  does contain it; exports and group versions never do.
- The server resolves names, drops people who are not in the group, and accepts
  "saved" only for an entry that exists.
- Your own other devices are not shown to you.
- Guests share too. They have no account to keep a switch on, so there is none
  for them.
- Editing sends no figures at all, only which entry.
