# Live entries implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Show who is adding or editing an entry in a group while they do it.

**Architecture:** Each open form keeps one expiring row in `live_entries` through a PUT route that also sends the existing PostgreSQL notice. The existing SSE stream reads the rows and sends them as a named event; a client provider in the group layout holds them for the pill, the rows, the entry page and the form.

**Tech Stack:** Next.js route handlers, Drizzle/PostgreSQL, SSE, React, Tailwind, next-intl, vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-live-entries-design.md`

## Global constraints

- A row expires 60 s after the last word; the form speaks every 20 s, 1.2 s after typing pauses, and falls silent after 2 min idle.
- The notice carries identifiers only. Every read is behind `authorizeGroup`.
- No arbitrary `text-[…]`; no money tone or `--primary` on an amount; 44px targets.
- Motion is opacity, scale, translate, rotate; each class is in both hold-still lists in `globals.css`.
- Strings in `en`, `fr`, `de`; the other catalogues follow what `messages.test.ts` asks.
- No new environment variable. Off in demo mode.

## Review focus

- A late PUT after the form closed must not bring the entry back → Task 1 (`seq`).
- A member naming another person's row id must not overwrite it → Task 1.
- A form left open on a locked phone must go away, and come back on return → Task 3.
- Somebody whose name or description is long must not push the pill off a 320px screen → Task 4.
- A save that was queued offline must not be announced as saved → Task 5.

### Task 1: Store, route and preference

**Files:** `src/lib/db/schema/live.ts`, `drizzle/0055_live_entries.sql`, `src/modules/live/entries.ts`, `src/modules/live/entry-shape.ts`, `src/app/api/groups/[groupId]/live/entries/route.ts`, `src/modules/api-tokens/scope.ts`, `src/lib/security/rate-limit.ts`, `src/worker/run.ts`; test `tests/integration/live-entries.test.ts`.

**Produces:** `saveLiveEntry(access, input): Promise<void>`, `readLiveEntries(access): Promise<LiveEntry[]>`, `pruneLiveEntries()`, `setSharesLiveEntries(userId, on)`, `sharesLiveEntries(userId)`, and from `entry-shape.ts` the types `LiveEntry`, `LiveEntryInput` and `liveEntryInputSchema`.

- [ ] Failing tests: others see it and the writer does not; editing carries no details; a lower `seq` changes nothing; another reader's id changes nothing; ended and expired rows are not read; `saved` needs a real entry of the group; people outside the group are dropped; the switch off stores nothing and clears what is there; a stranger gets 404, a key is refused, a guest may.
- [ ] Implement, run `pnpm test:integration`, commit.

### Task 2: The stream

**Files:** `src/modules/live/streams.ts`, `src/app/api/groups/[groupId]/live/route.ts`, `src/lib/live/{listen,live-path}.ts`; tests beside them and in `tests/integration/live-entries.test.ts`.

**Produces:** `event: entries` with a JSON `LiveEntry[]`; `listenToGroup({groupId, mark: string | null, onCount?, onEntries?})`. No mark means entries only.

- [ ] Failing tests: a PUT reaches an open stream; ending it reaches it too; a stream with no mark sends entries and no count; nothing is sent when nobody is adding; malformed data is dropped by the client.
- [ ] Implement, run, commit.

### Task 3: The client's two halves

**Files:** `src/components/live/live-group.tsx` (provider), `src/lib/live/share-entry.ts` (sender); tests beside them.

**Produces:** `<LiveGroupProvider groupId enabled sharing>`, `useLiveEntries(): readonly LiveEntry[]`, `useLiveSource()`, `shareEntry({groupId}): {tell(state), end(savedId?)}`, `useShareEntry(state | null)`.

- [ ] Failing tests: one stream however many ask; entries drop when their time is up; speaks after the pause, repeats every 20 s, stops hidden and after 2 min, returns on typing; `end` is the last word.
- [ ] Implement, run, commit.

### Task 4: What the group sees, and how it moves

**Files:** `src/components/live/{live-face,live-pill,live-sheet,entry-being-edited}.tsx`, `src/components/groups/live-changes.tsx`, `src/components/expenses/{transactions,transactions-table}.tsx`, both entry pages, `src/app/globals.css`, `messages/*`.

- [ ] Failing tests: the pill's words for one, two and three people; details; hidden under an open drawer; the sheet's lines; the row's subtitle; the entry's line; announced once.
- [ ] Implement, run, commit.

### Task 5: The form, and the switch

**Files:** `src/components/entries/{add-entry-form,live-match}.ts(x)`, `src/components/settings/share-typing.tsx`, `src/app/settings/account/page.tsx`, `src/modules/profile/actions.ts`.

- [ ] Failing tests: the note appears for a match and not otherwise; it becomes "just added" with View; saving still works; the edit form's note; a save ends as saved, an offline one as ended; the switch saves in silence and speaks a refusal.
- [ ] Implement, run, commit.

### Task 6: Docs and proof

**Files:** `docs/live-updates.md`, `docs/offline.md` where it promises drafts stay private, comments in `src/lib/offline/drafts.ts` and `src/components/entries/draft-row.tsx`, `todo/now/funny-wozniak-jjtvv7.md`.

- [ ] Two signed-in browsers against a real database: every row of the motion table, phone and desk, light and dark, reduced motion.
- [ ] Lint, typecheck, format, unit, component and integration tests. Push, draft pull request.
