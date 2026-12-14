# Offer to link older guest seats to an account, from a verified email or a request the account holder accepts

Branch: `feat/link-guest-seats-by-email`

See: `docs/design/people-across-groups.md` (§4 D, §5 step 4)

From #540. A guest seat whose stored email equals an account's verified address
is offered to that account in the same preview as `claim-all-guest-seats`. A
group admin can ask a person to link a guest seat, which sends a request and
never links outright. No matching on names. Merging two seats inside one group
stays `merge-guest-on-invite`.
