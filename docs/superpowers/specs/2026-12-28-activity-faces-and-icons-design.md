# Activity: a face, an icon and a plain sentence

Approved in conversation on 2026-12-28 (layout A, web and iPhone app).
Boards: the "Balancia · Activité" canvas.

## Why

The group's history was a column of grey dots and long muted sentences, each
with the title, the amount, the old amount and "via an AI assistant" run
together: "edited “IKEA – …”: the receipts · via an AI assistant". A reader
had to read every line to find out who did what. Some lines were also not
grammatical ("Tu a fait une copie").

## What a line is

1. **Who**: a 40px face (32px from `lg`), the reader's own in the accent, and
   the Balancia mark for what the app did by itself.
2. **What kind**: a badge on the face's corner, one icon per act. A deletion
   and a removed person are red. The badge is never the only cue: the
   sentence says the same thing.
3. **The sentence**: name and verb, nothing else: "Camille changed the
   amount". The time is at the right.
4. **What it was about**: the entry's title, and its amount in ordinary ink,
   never a money colour. A deleted title is struck through.
5. **Only when there is something to say**: what it was before ("was €10.00"),
   the AI assistant mark, Restore or Undo.

From `lg` the same parts stand on one row of the day's card.

A screen reader gets one sentence with its pauses in; the face, the badge and
the pieces are hidden from it.

## Runs of small edits

Edits by one person, made the same way (by hand or through an assistant), at
most ten minutes apart and on one day, are one row that opens: "You changed
the category of 2 expenses". Never folded: an edit that moved the amount,
the type, who paid or the split (each changes who owes whom), an edit that never recorded what it changed, and everything that is
not an edit of an expense. Folding happens after the assistant filter.

## Wording

- One field has its own verb ("changed the category", "updated the
  receipts"); two or three are listed; from four, two and a count.
- A receipts edit does not record whether one was added or removed, so the
  words stay neutral.
- A repayment is "their", "your" or "a" repayment, and the line under it says
  who paid whom.
- A personal link is "created", since nothing records that it was sent.
- The reader's lines (`activity.self.*`) are complete in every language.
- The overview's "Since your last visit" says the same words.

## Approaches

- **A. Face first, icon on its corner (picked).** The person is what the eye
  looks for, and it is how the inbox already draws the same events.
- **B. Icon first, small face in the sentence.** Scans by kind of act, but the
  person becomes a detail, and it is a second drawing of what the inbox does.
- **C. Keep the dot, add an icon in the text.** Smallest change; leaves the
  long sentences, which are the problem.

## Not in this

No new event, column or API field; no new filter; no change to the inbox, to
notifications or to what can be restored.

## Left to the builder

The shape of the code, the exact message keys, SF Symbols for the phone.
