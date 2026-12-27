# Group statistics implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the group statistics page with the approved mockup.

**Architecture:** A new pure module turns the ledger rows into one report holding every period and currency. The page serialises it once; a client island switches period, currency and bar without a request and writes the first two into the address. `group-stats.ts` stays as it is for the mobile API.

**Tech Stack:** Next.js server component, React client island, Tailwind, next-intl, vitest.

**Spec:** `docs/superpowers/specs/2026-12-27-group-statistics-design.md`

## Global constraints

- Money is `bigint` minor units, a decimal string once it crosses to the client.
- Only the seven type sizes; sentences from `text-xs`; 44px targets on a phone.
- No money tone, no `--primary` and no `--chart-2` on this screen.
- Strings in `en`, `fr`, `de`. Invented names and figures in tests.
- `GET /api/groups/:id/stats` and `member-stats.ts` do not change.

## Review focus

- A period that ends mid-month: the bar's link stops at the period, not the month.
- An entry dated in the future: counted nowhere, as today.
- Somebody who left: their row stays, so the rows add up to the total.
- A reader who is not a participant: no "You" figures.
- An address naming a period or currency the group does not have: the default.

### Task 1: The report

**Files:** create `src/modules/groups/spending-report.ts` and its test; modify `src/modules/groups/group-stats-service.ts`.

**Produces:** `computeSpendingReport(input): SpendingReport`, `loadSpendingReport(access, options)`, `periodsOf(...)`, and the types `ReportPeriod`, `ReportCurrency`, `ReportBucket`, `ReportEntry`, `ReportMember`, `ReportCategory`.

- [ ] Tests: twelve whole months; a year per calendar year with spending; the default period; buckets clipped to the period; the entry that made most of a bucket; paid sums equal to the total with a removed member; the median month counts empty months; months that made most of it; the comparison and when there is none; the five largest; future entries left out.
- [ ] Watch them fail, implement, watch them pass, commit.

### Task 2: The screen

**Files:** rewrite `src/components/groups/group-statistics.tsx` and its test; create `stats-chart.tsx`, `stats-breakdown.tsx`, `stats-people.tsx`, `stats-links.ts` beside it; modify `src/app/groups/[groupId]/stats/page.tsx`, `messages/*.json`.

**Consumes:** Task 1's report, serialised by `spendingReportView(report)`.

- [ ] Tests: the address holds the period; tooltip on hover and focus and not on touch; a pressed bar moves the readout and its link; a dominant category opens by itself; each link's address; the difference in words with no money colour; the small group; the currency switch; no count in a link when there are several currencies; not a participant.
- [ ] Watch them fail, implement, watch them pass, commit.

### Task 3: In the running app

- [ ] Look at the chalet, the flat share and the trip at 1280 and 390 px, light and dark, in English, French and German. Hover, focus and press the chart.
- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm test`, the integration and accessibility tests, `pnpm build`.
- [ ] Update the docs that describe the screen, the README picture, and the item in `todo/now/`.
