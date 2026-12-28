# Activity faces and icons: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every line of a group's history shows who did it, what kind of act it was, and one short natural sentence, on the web and in the iPhone app.

**Architecture:** `describe.ts` stops returning one string and returns the parts of a line; a pure `glyph.ts` names the icon; a pure `runs.ts` folds small edits; `activity-feed.tsx` lays the parts out. The iPhone app mirrors the three pure files and reads the same `activity.*` messages through `gen_catalog.py`.

**Tech Stack:** Next.js, next-intl, Tailwind, lucide-react, vitest; SwiftUI.

**Spec:** `docs/superpowers/specs/2026-12-28-activity-faces-and-icons-design.md`

## Global Constraints

- Copy complete in `en`, `fr` and `de`, `self.*` included; French uses U+2019, U+00A0 before `:` and inside « », no `de {name}`, tutoiement.
- Plurals only as `{count, plural, =0 {…} one {…} other {…}}`: `gen_catalog.py` reads no other shape, and no `select`.
- Seven type sizes; `text-2xs` for labels only. No money colour and no accent on an amount.
- Icons are `aria-hidden`; colour is never the only cue. Restore and Undo keep their behaviour and their silence.
- No new dependency, no schema or API change.

## Review Focus

- An event from a newer or older version (unknown action, no metadata): a sentence and an icon, never a crash or an empty row.
- A very long title or name on a phone: the title truncates, the amount and the time stay whole.
- A run that contains a deleted or since-deleted entry: its children link only to what still opens.
- A name that is missing (person gone): the short repayment sentence, and no "undefined → you".
- Keyboard and screen reader: Restore is reachable, a folded run says it is closed, nothing is read twice.

### Task 1: The parts of a line

**Files:** Modify `src/components/activity/describe.ts`, `messages/{en,fr,de}.json`; Test `describe.test.ts`

**Produces:**

- `interface ActivityWords { sentence: string; detail: string | null; spokenDetail?: string; amount: string | null; note: string | null; struck: boolean; assistant: boolean }`
- `wordActivity(entry, translate, reader?): ActivityWords`
- `speak(words, translate): string`, the parts joined by ", " with the assistant's road in words
- `describeActivity(entry, translate, reader?): string` = `speak(wordActivity(…))`
- `actorOf`, `didByReader`, `amountOf`, `NOBODY` unchanged

- [ ] Rewrite `describe.test.ts` for the parts: each family in English, French for agreement, and one test that every `activity.X` said by a reader has `activity.self.X` in en, fr and de
- [ ] See it fail, rewrite the messages and the module, see it pass
- [ ] Commit

### Task 2: The icon of a line

**Files:** Create `src/components/activity/glyph.ts`, `glyph.test.ts`, `activity-face.tsx`

**Produces:** `type ActivityGlyph`, `glyphOf(entry): ActivityGlyph`, `isRemoval(glyph): boolean`, `<ActivityFace name hueKey own glyph />` (`name: null` draws the Balancia mark)

- [ ] Test: one row per act in the design's table, plus an unknown action → `edit`
- [ ] Implement, commit

### Task 3: Runs of small edits

**Files:** Create `src/components/activity/runs.ts`, `runs.test.ts`

**Produces:** `foldRuns(entries): ActivityEntry[][]` (order kept, a lone entry is a run of one), `wordRun(run, translate, reader): ActivityWords`, `runGlyph(run): ActivityGlyph`

- [ ] Tests: same person and field folds; ten minutes exactly folds, more does not; amount, type, payers, split, missing `changed`, another person, assistant beside by-hand, and a deletion between never fold; two entries, three entries, one entry edited three times, mixed fields, an income among expenses
- [ ] Implement, commit

### Task 4: The feed and the overview

**Files:** Modify `activity-feed.tsx`, `since-last-opened.tsx`, `activity-filter.tsx`; Create `folded-run.tsx` (client: the toggle and `Collapse`); Test `activity-feed.test.tsx`, `since-last-opened.test.tsx`

- [ ] Tests: badge and face on every row, mark for Balancia, one accessible name per link, struck title on a deletion, Restore outside the link, a run opens and its children link only where openable, no assistant text twice
- [ ] Implement; `pnpm lint`, `pnpm typecheck`, `pnpm test`; look at it at 390px and 1280px, dark and light, in French
- [ ] Update `docs/mobile-api.md` (_Reading the activity log_: `receipts` in `changed`) and the design system's activity rows; commit; draft pull request

### Task 5: The iPhone app (its own repository and branch)

**Files:** Modify `ActivityWording.swift`, `ActivityLog.swift`, `ActivityScreen.swift`, `OverviewTab.swift`, `scripts/languages.py` and the six languages only the app offers; Create `ActivityGlyph.swift`; regenerate `Localizable.xcstrings`

- [ ] Mirror tasks 1 to 4 by name; translate the new `activity.*` keys into es, it, nl, pl, sv and el
- [ ] Run every `scripts/check_*.py`; draft pull request that says the build and the simulator were not run here
