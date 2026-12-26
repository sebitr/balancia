# Splitwise imports with the day and the month swapped

Merged: 2026-12-26 in #621

A Splitwise export saved again by a spreadsheet has dates like `03/07/2026`.
Each was read alone, month first when in doubt, so 3 July became 7 March while
14 July stayed where it was, and nothing said so.
