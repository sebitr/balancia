# Be a guest in several groups on one device, instead of the second guest link replacing the first

Branch: `feat/guests-several-groups`

See: `docs/design/people-across-groups.md` (§4 A, §5 step 1)

From #540. The `balancia_guest` cookie holds one session, so opening a second
group's guest link in the same browser loses the first. Keep a short list of
guest sessions instead and show them as "Your groups on this device". Each seat
stays a seat in one group on the server; only the device remembers several.
