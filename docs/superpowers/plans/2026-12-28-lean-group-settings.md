# Lean group settings: plan

**Spec:** `docs/superpowers/specs/2026-12-28-lean-group-settings-design.md`
**Built:** in one session, one review of the whole branch at the end.

1. **Rows.** `settings-row.tsx`: a `tone="destructive"`, a described button row,
   `SettingsFactRow` (opens nothing, may carry a switch) and
   `SettingsDownloadRow`.
2. **Details.** `group-details-rows.tsx` from `group-settings-form.tsx`: one
   draft for name, icon, description and timezone, because every write sends
   every field. The panel is `GroupIconPicker` with a title and a description
   slot. Closing on an empty name puts the stored one back.
3. **Link.** `invite-link-setting.tsx` from `invite-link-card.tsx`: a row and a
   panel, closed while archived.
4. **Data.** `export-setting.tsx` from `export-card.tsx`; the versions row is
   drawn by the page.
5. **For the reader.** `group-notifications-row.tsx`, and `LeaveGroup` drawn as
   a row, sharing `outstanding.ts` with People.
6. **Ending it.** `danger-zone.tsx` becomes `ArchiveRow` and `DeleteRow`.
7. **Page and navigation.** Order by role and state; guests lose the place.
8. **Words** in English, French and German; design-system pages; todo item.

**Watch for:** a description edited in the panel lost by a timezone change; an
empty name; a refused mute; a member who owes; a 120-character group name; an
archived group.
