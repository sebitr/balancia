# Group settings, as a short list

Approved by the owner on 2026-12-28, from mockups.

## Why

An owner opening a group's settings met six cards, most with bordered boxes
inside, and about fourteen help texts of equal weight. Import was there twice,
Activity was a shortcut under its own tab, and a member mostly read that only
the owner may change things. An archived group still offered its link, which
the server refuses.

## What it is

One column of one-line rows, each showing its current value. No help text on
the page: an explanation lives in the panel or the confirmation where it
matters.

| Row              | Owner | Member | Opens                                            |
| ---------------- | ----- | ------ | ------------------------------------------------ |
| Name and icon    | yes   |        | a panel: name, icon, colour, description         |
| Group link       | yes   |        | a panel: share, copy, expiry, revoke             |
| Timezone         | yes   |        | the picker, which says what a timezone decides   |
| Notifications    | yes   | yes    | nothing: a switch, saved in silence              |
| Export or import | yes   | yes    | a panel: CSV, Excel, JSON, and the import screen |
| Earlier versions | yes   | yes    | its screen, which says they are not a backup     |
| Archive group    | yes   |        | nothing: done at once, with Undo                 |
| Delete group     | yes   |        | the confirmation that asks for the group's name  |
| Leave group      |       | yes    | the confirmation; or says why it cannot be done  |

- **Archived:** Restore stands first. The link row says it is closed and opens
  nothing, and import goes. The People screen drops its link row too.
- **No version yet:** the row says when the first is kept and opens nothing. A
  server that keeps none, or an archived group, with none kept, has no row.
- **A guest** has nothing to set, so has no Settings place. On the phone's bar
  Activity takes the seat, which keeps Add in the middle. The address sends a
  guest to the group.

## What left, and where it is

Activity has its tab, and the overview's row on a phone. Recurring is on
Transactions once there is a rule, and the entry form makes the first. The
shared currency is on every amount and, on a desktop window, a badge beside the
group's name. Cloud backup covers the
whole account and stays there.

## Approaches

1. **Tidy the cards**, two columns with merged cards and shorter help. Shown
   first and turned down: still too much on the page.
2. **A list of values with panels** (chosen). One more tap to rename or share
   from here; sharing stays direct on People.
3. **A hub with sub-screens**, as the account's settings are. Eight rows do not
   need a second level.

## Not in this change

The header's icon tile stays in the accent while the form's is in the group's
own colour: deliberate, and on every tab. Transferring ownership does not exist.
