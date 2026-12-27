# The add form downloads less, and opens sooner on a phone

Merged: 2026-12-27 in #675

The scanner's camera, reader and review screens are fetched for a receipt, the
repeat preview works its dates out without a time zone library, and the currency
button describes one currency rather than all of them. That is 95 kB of script
instead of 139, and 0.96 s from tap to form on a slow phone instead of 1.12 s.

Most of what is left is drawing the form itself, not fetching it.
