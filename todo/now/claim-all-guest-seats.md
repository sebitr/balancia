# Bring every guest group on this device into a new account, from one checklist that shows what moves

Branch: `feat/claim-all-guest-seats`

See: `docs/design/people-across-groups.md` (§4 B, §5 step 2)

From #540. Today sign-in claims only the seat behind the cookie, and skips it
without a word when the account is already in that group. Show each seat the
device holds, with its balance per currency and number of entries, ticked by
default, and a disabled row with its reason where a seat cannot come. Depends
on `guests-several-groups`.
