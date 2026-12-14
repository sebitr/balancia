# Answer a request to take a seat from the phone: list, Accept, Not me, undo

Branch: `feat/mobile-seat-requests`

See: `docs/mobile-api.md` (_Requests to take a seat_), `docs/design/people-across-groups.md` (§8, §9)

From #540. The web inbox draws a card with Accept and Not me for every request
an owner sends by picking somebody they know, or by asking an account to take
a guest seat. The mobile API left `invitation.received` and
`invitation.declined` out of `/api/notifications` so an older app could not
choke on them, which also left the iOS app no way to see or answer a request.
This adds the routes the app needs, under the web's own rules: only the named
account answers, nothing about the group's money before Accept, and no other
person's account id in any answer. The iOS screen is a separate change in
`balancia-ios`.
