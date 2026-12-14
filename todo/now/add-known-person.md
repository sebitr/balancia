# Add somebody you already share a group with by picking them, and let them accept with one tap

Branch: `feat/add-known-person`

See: `docs/design/people-across-groups.md` (§4 C, §5 step 3)

From #540. Suggest account holders you are in an active group with now, never
guests and never a server-wide search. Picking one makes the seat at once and
sends them an in-app request (Accept / Not me); the seat becomes theirs only on
Accept, through `redeemInvitationAs`. Needs the invitation to name the account
it is for. No other person's account id reaches the browser.
