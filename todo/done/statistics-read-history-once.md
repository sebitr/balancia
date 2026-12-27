# Statistics and a member's page read a group's history once, not twice

Merged: 2026-12-27 in #653

Both pages read every entry, payer and share for themselves, beside the balance
loader reading the same rows again. They now work from its rows, and an entry's
weekday, week and month come from the calendar rather than from a zoned date
object each. In a group of 4,000 entries the statistics went from 511 ms to
297, and a member's page from 451 to 292.
