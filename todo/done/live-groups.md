# Say when somebody else changed the group you have open

Merged: 2026-12-26 in #617

A button over the page, never a page that moves by itself. The idea is from the
owner's `webapp-framework`; `docs/live-updates.md` has the reasoning.

A push notification landing on an open tab still refreshes the page on its own
(`notification-refresh.tsx`), which is older than this and was left alone.
