# Menus, sheets and the other controls move from Radix to Base UI

Merged: 2026-12-27 in #659

Same look and behaviour, on `@base-ui/react` in place of `radix-ui`. Work that
waits for a surface to close goes through `useAfterClosing`: a click made from
Base UI's `finalFocus` is lost.

Not tried in Safari, Firefox, on a phone or with a screen reader.
