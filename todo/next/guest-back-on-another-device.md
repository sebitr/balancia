# A guest on another device, or back after a month, gets into their group without asking the owner for a link

See: `docs/faq.md` ("Does everyone in a group need an account?")

Left open by #709, from #708. The group's shared link knows a returning guest
only by the live session in their browser, and a session ends after 30 days.
Anywhere else they are asked who they are, and picking their own name is
refused: `joinAsGuest()` (`src/modules/join/service.ts`) answers `taken` for a
place that already has a personal link. Typing the name again makes a second
place. A guest who joined by the shared link was never shown a personal link of
their own, so today only the owner can let them back in.

Decide first what proves the place is theirs. The shared link is the same for
everybody in the group, so a name picked from the list is not proof: rule 3 of
`docs/design/people-across-groups.md`.
