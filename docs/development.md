# Development

Two ways to run Balancia while working on it. [In Docker](#setup-in-docker)
needs nothing on your machine but a container runtime. [On the host](#setup-on-the-host)
is faster and integrates better with editors and debuggers. Both end up at
<http://localhost:3000>, and they share nothing, so you can switch freely.

## Setup: in Docker

```bash
docker compose -f compose.dev.yaml up --build     # or: pnpm dev:docker
```

That builds the development image and starts PostgreSQL 18, the migrations, the
Next.js dev server with hot reload, the background worker in watch mode, and
Mailpit. First run takes a few minutes — mostly `pnpm install` inside the
container; later starts are seconds.

| Where                                                   | What                                                |
| ------------------------------------------------------- | --------------------------------------------------- |
| <http://localhost:3000>                                 | The app                                             |
| <http://localhost:8025>                                 | Mailpit — every email the app sends, caught locally |
| `postgres://balancia:balancia@127.0.0.1:55432/balancia` | PostgreSQL, published for host tooling              |

Your working tree is mounted into the containers, so an edit on the host is
what the dev server compiles. `node_modules` and `.next` deliberately are _not_
shared with the host: the host's are built for macOS, the containers need Linux
binaries. When the lockfile changes, the container reinstalls on next start —
no rebuild needed.

Seed data, a shell inside the app environment, and shutdown:

```bash
docker compose -f compose.dev.yaml run --rm seed      # or: pnpm dev:docker:seed
docker compose -f compose.dev.yaml run --rm shell     # pnpm, drizzle-kit, vitest
docker compose -f compose.dev.yaml down               # add -v to drop the database
```

Because PostgreSQL is published on 55432, host-side tooling works against the
containerised database too. Point `DATABASE_URL` in `.env.local` at
`postgres://balancia:balancia@127.0.0.1:55432/balancia`, and `pnpm db:generate`,
`pnpm db:migrate` and `pnpm db:seed` all follow it there; `psql` takes the same
string on its command line. The integration suite is the exception — it reads
`TEST_DATABASE_URL` from the environment and no file at all, see
[Integration tests](#integration-tests).

Overridable ports: `DEV_APP_PORT`, `DEV_DB_PORT`, `DEV_MAILPIT_UI_PORT`,
`DEV_MAILPIT_SMTP_PORT`. Log level: `DEV_LOG_LEVEL`.

Exchange-rate suggestions are off in the dev stack too, for the same reason
they are off in production — they reach a third party. To work on them:

```bash
DEV_EXCHANGE_RATE_PROVIDER=frankfurter pnpm dev:docker
```

**Stop any host-side server on 3000 first.** If a `pnpm dev` or `pnpm start` is
already listening there, Docker will still report the port as published — it
binds the IPv4 address while the Node process holds the IPv6 one — and
`localhost:3000` resolves to IPv6 first. The result is that you appear to be
testing the container while every request goes to the host process. Check with
`lsof -nP -iTCP:3000 -sTCP:LISTEN`, or set `DEV_APP_PORT` to something else.

**The container runs webpack, not Turbopack.** It is the one deliberate
difference from a host `pnpm dev`. Turbopack's file watcher does not fire for a
bind-mounted tree — not even for edits made inside the container, and
`watchOptions.pollIntervalMs` does not help — so it serves a stale compile
indefinitely, which is worse than being slow. Webpack polls and picks up an
edit in about a second. Bundler-specific behaviour is therefore worth
confirming with a host `pnpm dev` before you trust it. `DEV_BUNDLER_FLAG=--turbopack`
switches back once upstream watching works.

`compose.dev.yaml` is for development only — fixed public secrets, no
hardening, source mounted live. Production self-hosting is `compose.yaml`, a
different image built from `Dockerfile`.

## Setup: on the host

### Prerequisites

- **Node.js 24 LTS**
- **pnpm 11** — the version is pinned in `packageManager`; run `corepack enable`
  and it will use the right one
- **PostgreSQL 18** — locally, or in Docker

```bash
pnpm install

# A PostgreSQL to develop against. Anything works; this is the quickest:
docker run -d --name balancia-dev-db \
  -e POSTGRES_USER=balancia \
  -e POSTGRES_PASSWORD=balancia \
  -e POSTGRES_DB=balancia \
  -p 5432:5432 postgres:18-alpine

cp .env.example .env.local
# set at minimum:
#   DATABASE_URL=postgres://balancia:balancia@localhost:5432/balancia
#   AUTH_SECRET=dev-only-secret-0123456789abcdef0123456789abcdef

pnpm db:migrate
pnpm db:seed        # optional; prints a sign-in and a guest link
pnpm dev
```

The seed creates one user (`ada@example.com` / `balancia-dev-password`), a
converted-currency group and a separate-currency group, expenses using all four
split methods, a multi-payer expense, a settlement, a recurring template, and
the activity history that goes with them.

Run the background worker in a second terminal when you need recurring expenses
or import jobs:

```bash
pnpm dev:worker
```

## Commands

| Command                 | What it does                                   |
| ----------------------- | ---------------------------------------------- |
| `pnpm dev`              | Development server                             |
| `pnpm dev:worker`       | Background worker, watching for changes        |
| `pnpm build`            | Production build, then the service worker      |
| `pnpm start`            | Serve the production build                     |
| `pnpm lint`             | ESLint                                         |
| `pnpm typecheck`        | `tsc --noEmit`, on TypeScript 7                |
| `pnpm test`             | Unit and component tests                       |
| `pnpm test:integration` | Integration tests against real PostgreSQL      |
| `pnpm test:all`         | Everything except Playwright                   |
| `pnpm test:e2e`         | Playwright journeys                            |
| `pnpm db:generate`      | Generate a migration from schema changes       |
| `pnpm db:migrate`       | Apply migrations                               |
| `pnpm db:seed`          | Development fixtures                           |
| `pnpm icons`            | Regenerate PWA icons from the wordmark         |
| `pnpm weblate`          | Local Weblate for wording and languages        |
| `pnpm audit:prod`       | Vulnerability check on production dependencies |

## Project layout

```
src/
  app/                    routes, layouts, route handlers
    (auth)/               sign-in, register, forgot and reset password
    (app)/                dashboard, profile, notifications, admin
    groups/[groupId]/     group pages — members and guests
    join/ invite/         join links and invitations
    api/                  route handlers (auth, attachments, health)
  modules/                domain logic, by domain
    auth/                 passwords, sessions, WebAuthn, mail
    groups/               groups, participants, invitations
    expenses/             allocation, splits, expense service
    settlements/
    payouts/              payout addresses, deep links, QR codes
    balances/             the balance engine (pure) and its service
    currencies/           ISO 4217, money, conversion
    recurring/            schedule maths and generation
    categorization/       category and subcategory classification
    receipts/             parsing scanned receipts into lines and amounts
    attachments/          stored receipt files
    imports/              Splitwise adapters and staged import
    exports/              CSV and spreadsheet output
    join/                 join links: redemption, expiry, matching
    guests/               guest participants
    reminders/            debt reminders and their wording
    notifications/        push and email delivery
    activity/             append-only history
    profile/              display name, avatar, accent, surfaces and contrast
    demo/                 demo-mode sessions and their dataset
    telemetry/            opt-in usage reporting
  lib/
    db/                   Drizzle schema, client, migrations
    jobs/                 pg-boss wiring
    storage/              local and S3 drivers
    security/             authorization, tokens, guest sessions, rate limits
    offline/              outbox, replay, IndexedDB snapshot
    pwa/                  install and service-worker glue
    push/                 VAPID signing, RFC 8291 payload encryption
    ocr/ doc-scan/        receipt text extraction, page detection, dewarping
    semantic/             on-device model for categorisation
    pdf/                  PDF rendering
    color/                OKLCH conversion and contrast maths
    metrics/ analytics/   Prometheus metrics, Umami events
    telemetry/            telemetry transport
  components/             React components
  worker/                 run.ts (queue subscriptions), index.ts (standalone)
  i18n/                   locale negotiation, formats, catalogue loading
  types/                  ambient type declarations
  proxy.ts                Next.js 16's proxy (former middleware) — CSP, origins
  instrumentation.ts      startup hook
messages/                 en.json and fr.json — the two shipped catalogues
tests/
  integration/            real-database tests
  e2e/                    Playwright journeys
  helpers/                factories and shared test utilities
  setup/                  per-project setup files
  fixtures/               anonymised sample files
drizzle/                  committed SQL migrations
```

### The boundaries that matter

These are enforced by ESLint, not just convention:

- **Domain modules do not import React or Next.js.** Services, engines and
  repositories must be usable from the worker, which has no request context.
  The adapter files that bridge the two — `actions.ts`, `actor.ts`,
  `cookies.ts` — are explicitly exempt, because bridging is their job.
- **UI components never query PostgreSQL.** Server Components call module
  services.
- **Services own transactions.** A financial write and its activity event
  commit together, or not at all.
- **Repository queries are scoped by group.** Records are never fetched by bare
  ID and authorized afterwards.

## Testing

### Unit and property tests

```bash
pnpm test
```

Fast, no database. This is where the money rules live: allocation, splits,
currency conversion, the balance engine, recurrence maths. The invariants —
allocations sum to the total, balances sum to zero, conversions are
deterministic — are checked with **fast-check** against randomised inputs, not
just chosen examples.

### Integration tests

```bash
export TEST_DATABASE_URL=postgres://balancia:balancia@localhost:5432/balancia
pnpm test:integration
```

These create a dedicated `<database>_vitest` database, apply the **committed
migrations** (not a schema push, so migrations are themselves under test), and
truncate between tests. They cover transactional integrity, authorization
boundaries, guest isolation, import retry safety, recurring idempotency and
receipt security.

### Playwright journeys

```bash
# A separate database for e2e
createdb balancia_e2e
DATABASE_URL=postgres://balancia:balancia@localhost:5432/balancia_e2e pnpm db:migrate

pnpm build
E2E_DATABASE_URL=postgres://balancia:balancia@localhost:5432/balancia_e2e pnpm test:e2e
```

Playwright starts a **production** build, so the journeys exercise what a
self-hoster actually runs.

`tests/e2e/accessibility.spec.ts` runs axe (`@axe-core/playwright`) over the
screens every reader passes through — sign-in, the dashboard, a group, adding
an expense and settling up at a desk; notifications, transactions, statistics,
members, activity and the settings on a phone — and fails on any **serious** or
**critical** violation of WCAG 2.2 AA, 24px targets included. Each is read in
both themes, the dark one for contrast alone. A new screen is a line in that
file; give it something to show first, since an empty one has nothing to fail.
The unit rules (field sizes, type scale, tap targets, token contrast) all read
source; this is the one check that reads the page the browser built, which is
where a button with no name or an `aria-controls` pointing at nothing shows up. Moderate and minor findings are
not gated; the failure message lists the rule and the first elements it hit.

Passkey tests drive Chrome's WebAuthn virtual authenticator over CDP: the
browser produces a genuine attestation and assertion, and the server verifies
signature, origin, relying-party ID and challenge. Nothing is stubbed
server-side.

That authenticator answers without being asked, which the sign-in page's
conditional request turns into a trap: arrive at `/sign-in` with a credential
on it and the page signs itself in before a test can click anything. So a test
that means to reach that page some other way turns presence simulation off
first — `setPasskeyPresence(client, authenticatorId, false)` in
`tests/e2e/helpers.ts` — and hands it back once the ceremony it does want is
under way. A real authenticator waits for a fingerprint; this is how it is told
to do the same.

### What CI does with them

`.github/workflows/ci.yml` runs all of the above on every pull request, and
`release.yml` runs the same file again on `main` and on a version tag before it
publishes anything. Two things about it are not obvious from the list of
checks.

**The integration tests run in two halves, each on a runner with a PostgreSQL
of its own.** Within one run the files take turns, because they share a
database, so a second database is the only way to do two at once. **Integration
tests**, the check the ruleset requires, is a small job that passes only if
every half did. To run one half here, give it a database nothing else is using:

```bash
pnpm test:integration --shard=1/2
```

**A pull request that changes only prose skips the slow jobs.** Prose means
Markdown in `docs/`, in `todo/` or at the root, and nothing else in the same
pull request. The integration, build, Playwright and Docker jobs then start,
find that out from `scripts/ci-scope.sh` and pass without doing their work;
each log says so. Lint and formatting, the unit tests and the dependency audit
always run, since some of them read Markdown. `main`, a tag and a run started
by hand always do everything.

A new test or build step that reads a file from `docs/` or `todo/` belongs in
the unit tests. In one of those four jobs, a pull request that breaks it by
editing the file would pass, and `main` would fail after the merge.

## Cutting a release

From GitHub: **Actions → Cut a release → Run workflow**, leave the branch on
`main` and type the version, such as `v9.0.0`. It tags `main` as it is at that
moment and starts `release.yml` on the tag. If the tag is made and no release
run appears, run **Publish image** by hand and pick the tag.

From a checkout, push a version tag on a commit of `main`, and nothing else:

```bash
git tag v9.0.0 origin/main
```

```bash
git push origin v9.0.0
```

`release.yml` then runs CI on that commit, publishes the image, and creates the
GitHub release with the installer attached. The release appears last, once the
installer is on it.

**Never publish the release on GitHub's page.** The README, the guides and the
homepage all download the installer from the latest release, and GitHub calls a
release the latest the moment it is published, while its installer is only made
at the end of that run. v3.1.0 was published by hand and its run failed, so
every install answered 404 for a week.

To write the notes yourself, use **Save draft** on that page instead, with the
tag the release will have, and then push the tag or press the button. The run
attaches the installer to your draft and publishes it. Notes can also be edited
afterwards.

If the run fails, there is no new release and installs go on using the previous
one. Run the failed jobs again if the cause was outside the repository;
otherwise fix it on `main` and cut the next number.

## Installing Balancia (PWA)

The service worker and the install experience are separate concerns. Serwist
owns the former (see `serwist.config.mjs`); everything about _offering_ the
install lives in `src/components/pwa/`.

**The worker is registered by the app, not by the root layout.** Registering
it installs a precache of every build chunk under the size line in
`serwist.config.mjs` — a few megabytes, fetched in the background — which is
right for somebody using the app and wrong for a visitor reading the homepage,
or for somebody who has opened a join link and not joined yet. `SerwistRegister`
is mounted by `AppShell`, which every signed-in screen and every group screen
renders in (guests' included), and by the settings layout; turning push on
registers it on demand, which the onboarding checklist needs. Once registered
it controls every page at the origin, the homepage included, so a cold start
with no signal still lands on the offline screen.
`src/components/pwa/serwist-register.test.tsx` fails if anything the homepage
or a join link renders mounts it.

`use-install-prompt.ts` is the single source of truth. It is a module-level
store rather than React state, because `beforeinstallprompt` fires exactly
once and can arrive before anything mounts. Components read it through
`useSyncExternalStore`, whose server snapshot offers nothing at all — so the
server renders no install affordance and the client fills one in after
hydration. Nothing ever appears and then vanishes.

It resolves one of four methods, and no component checks a browser itself:

| Method        | Where                               | What the user gets               |
| ------------- | ----------------------------------- | -------------------------------- |
| `prompt`      | Android and desktop Chromium        | The browser's own install sheet  |
| `ios-share`   | Safari on iOS and iPadOS            | Share → Add to Home Screen steps |
| `ios-browser` | Chrome, Edge, Firefox, Opera on iOS | "Open in Safari"                 |
| `unavailable` | Installed, or Firefox and friends   | Nothing                          |

Two entry points, deliberately unequal. **Settings → Help & about** carries
"Install Balancia" and stays available for as long as installing is possible.
**The dashboard** additionally shows a one-time suggestion, but only on the
branch where the visitor already belongs to a group — a new account never
meets it on first load. Waving that suggestion away is persisted to
`localStorage` and never asked again; the row in settings is unaffected,
because dismissal should silence a nudge, not remove a choice.

### Manual QA

Automated tests mock the browser APIs — `beforeinstallprompt` is Chromium-only
and standalone mode is not something jsdom or Playwright enters. So the matrix
below is checked by hand against a build served over HTTPS (installability
requires a secure origin; `localhost` counts, a LAN IP does not).

| Scenario                      | Expected                                                              |
| ----------------------------- | --------------------------------------------------------------------- |
| Android Chrome                | Menu action present; opens the native dialog; installs                |
| Android Chrome, after install | Action gone; home-screen launch opens standalone                      |
| Android Brave / Edge          | Same as Chrome — nothing keys off "Chrome" specifically               |
| Firefox for Android           | No install action anywhere                                            |
| iPhone Safari                 | Action present; opens the share-sheet steps; add to Home Screen works |
| iPhone Safari, standalone     | No install action                                                     |
| iPhone Chrome / Edge          | "Open in Safari"; never an Android-style prompt                       |
| iPad Safari                   | Detected as iOS despite the desktop user agent                        |
| Desktop Chrome / Edge         | Menu action present; native prompt works                              |
| Desktop Firefox / Safari      | No install action                                                     |

Check the sheet in both themes, and on a notched iPhone — it pads for
`safe-area-inset-bottom`.

## Changing the database schema

1. Edit the relevant file in `src/lib/db/schema/`.
2. `pnpm db:generate` — writes SQL to `drizzle/`.
3. **Read the generated SQL.** It is committed and applied to real data; a
   review here is cheaper than a migration incident.
4. `pnpm db:migrate` to apply locally.
5. Commit the schema change and the migration together.

What drizzle-kit does not model — a trigger, a function — goes in a custom
migration: `pnpm db:generate --custom --name <what_it_does>` writes an empty
SQL file and its journal entry, and the SQL is yours to fill in.
`drizzle/0039_first_account_is_admin.sql` is one.

Never edit a migration that has already been applied anywhere. The runner
records a checksum per migration and fails loudly if a file changes, which is
the behaviour you want when the alternative is silent divergence.

## Notes on the stack

**Money.** Never `number`. Amounts are `bigint` minor units end to end; they
cross JSON as strings. `src/modules/currencies/money.ts` is the only place that
formats them.

**The scripts read the same `.env` files the app does.** Next loads
`.env.local` and `.env` for `next dev` and `next build`; a `tsx` script is a
plain Node process and loads neither, which is how `pnpm db:migrate` came to
fail with "DATABASE_URL is required to run migrations" against an `.env.local`
that plainly had one. Every `tsx` entry in `package.json` now preloads
`scripts/load-env.ts`, which reads the same files in the same order Next does.
`drizzle.config.ts` imports it too — drizzle-kit brings its own dotenv, and
that one stops at `.env`.

It is `--import ./scripts/load-env.ts`, first on the line, for two reasons. An
`--import` written after the entry file is an argument to the script rather
than a flag to Node, and loads nothing; and the environment has to be in place
before the first module that reads it while being evaluated, which
`src/lib/logger.ts` does. Nothing it reads overwrites anything already in the
environment, which is what keeps the dev containers out of it: they bind-mount
the working tree, so the host's `.env.local` is sitting right there inside
them, and what Compose sets has to win. `src/lib/env.test.ts` fails the build
on a `tsx` entry that forgets the preload.

**Two TypeScripts are installed, on purpose.** `tsc` is TypeScript 7, the
native compiler: `pnpm typecheck`, `pnpm typecheck:indexing` and CI's type job
run on it, in about a fifth of the time TypeScript 6 took. TypeScript 7.0 has
no JavaScript API, though, and three things here need one — typescript-eslint,
the two tests that read source through `ts.createSourceFile`, and `next
build`'s own type check. So the `typescript` package name is
`@typescript/typescript6`, Microsoft's compatibility package: TypeScript 6 with
its API, and a `tsc6` binary rather than a second `tsc`. TypeScript 7 lives
under `@typescript/native`. Both read the same `tsconfig.json`, and the project
checks clean under each. When TypeScript 7.1 brings the API back, `typescript`
can become 7 and the alias can go.

The compatibility package ships no `tsserver.js`, so VS Code's "Use Workspace
Version" has nothing to select: use VS Code's own TypeScript, or the
"TypeScript (Native Preview)" extension for the TypeScript 7 language server.

**Server Actions** validate with zod, resolve the actor, then call a service.
No business logic lives in an action or a component.

**An action keeps its name from one build to the next.** Next salts it with a
key it makes up for each fresh build, which renamed every script that mentions
an action, and had every phone fetch them all again. `next.config.ts` gives it
one from `src/lib/action-ids.ts`. The key is public, so an action is written in
a file of its own and never inside a component, where Next would use that key
to encrypt what it closes over; a test holds that.

**TanStack Query** is used only where a client workflow genuinely benefits —
currently just passkey management, whose list changes after a browser-only
ceremony. Page data comes from Server Components.

**Client Components get a list of messages, not the catalogue.** A Server
Component sends the browser its rendered strings; only what a Client Component
asks for with `useTranslations` has to travel as messages, and until this was
split every page carried every string the app has. `src/i18n/client-messages.ts`
lists what does: the root provider carries `ROOT_NAMESPACES`, and each area —
the homepage, the `(auth)` screens, onboarding, a group — adds its own through
`AreaMessages`, mounted where that area begins. Mount it above any dynamic
segment, as `src/app/groups/layout.tsx` is above `[groupId]`: the router fetches
a layout again for every value of its parameter, strings and all. A new namespace in a Client
Component needs listing where that component renders.
`src/i18n/client-messages.test.ts` follows the imports the way the bundler
does, and names the file, the namespace and the provider it is missing from;
it fails as well on a listed path nothing reads any more, and on a namespace
that is not written out as a literal, which no reading of the code can check.
A component test hands its provider the whole catalogue unless it says
otherwise; `renderWithIntl(ui, { area: "group" })` (`tests/helpers/intl.tsx`)
hands it only what that area carries, so a string missing from the list shows
up as its key in the test and not only in the browser.

**A component imports the part of `modules/categorization` it uses.** The index
brings the classifier and its keyword list, 29 kB compressed, with it. Only the
entry form guesses a category, so everything else names `taxonomy`,
`confidence` or `normalize`, and
`src/modules/categorization/keyword-list-reach.test.ts` says so when one does
not.

**A formatter is made once.** `dateTimeFormat` and `numberFormat` in
`src/lib/intl.ts` hand back the `Intl` formatter already made for the same
locale and options. Making one costs some twenty times what using it does, so
nothing that runs once per row should call `new Intl.…` itself.

**A screen's content is shown when it arrives.** Every screen streams, skeleton
first, and React holds what replaces a skeleton back until 0.3 s after its last
paint. On the first load of a page a line in the root layout tells it not to:
`src/components/layout/reveal-at-once.ts`, which leans on a name inside React,
with a test beside it that runs React's own page and fails if the name goes.

**The service worker** never caches authentication endpoints, receipts or
mutations, and there is no offline data entry. That is deliberate: queueing
financial writes would need conflict resolution this product does not have.

**The entry drawer's URL carries no query string.** The drawer is an
intercepted route (`app/groups/[groupId]/@entry`), and everything a link tells
it — the debt to open on, that a draft should be put back, which sheet to
raise, the list filters to hand on — goes after the `#`, through
`src/components/entries/drawer-fragment.ts`, and is read on the client by the
drawer, through `useFragmentParams` and never from `window.location` during a
render: Next writes the URL as a navigation commits, so a drawer's first render
can still see the previous screen's. Next 16.3 mis-records the query of a
prefetched intercepted route, and with a query on the link the first open paid
for a retry from the root while a second open inside `staleTimes.dynamic`
rendered the loading skeleton for ever. Ordinary screens keep their queries; the
fault was specific to interception.

**A screen names itself, and offers the way back, on one line.**
`src/components/ui/page-header.tsx` is that line, and every screen reached by a
push uses it — the settings hub and its screens, an entry, a member, the
statistics, settling up, importing. It takes no size: pass `back` and the title
is a row label beside the arrow at `text-base`; leave it off and the title is
the page's own name at `text-2xl`. The arrow always animates as a `pop`,
because it is the way out whatever it points at. A settings screen's arrow
says `until: "lg"`: from `lg` up the hub stands beside it as a pane, so the
arrow goes there and the title leads. Under a group's header, a screen whose
tab or button already names it (Transactions, People, Statistics, Activity,
Settings, Settle up) passes `titleUntil="lg"`: from `lg` the title is kept for a
screen reader and not drawn, since the header above it says the same thing. The
arrow goes on Statistics, Activity, Settle up and Recurring for the same reason,
the header being the way back.

Two things it deliberately does not do. It carries no padding — it sits in the
column its screen already has, and a surface that sticks or clears a safe area
says so in `className`, which is all `SettingsScreen` still does. And it never
repeats what is directly beneath it: a screen opening on a hero that already
names it takes the arrow and no title, which is why `title` is optional. The
transcription for the Design pane is the _Screen header_ section of
`design-system/src/pages/components/navigation.html`; change one and change the
other.

**Form controls never go below 16px on a phone.** Safari on iOS zooms the page
in when a field smaller than that takes focus, and it does not zoom back out
afterwards — the layout is left scaled up until the reader pinches out by hand.
So anything typed into or picked from — `<input>`, `<textarea>`, `<select>` —
carries `text-base`, and its real size comes back at `md:` and up:
`text-base md:text-sm`. `Input` and `Textarea` already do this, so a call site
only has to keep it when it overrides the size. Buttons, and the triggers drawn as
them, are exempt; the browser only zooms for controls it can put a caret or a picker in.

Two things now hold that line without anyone remembering it.
`src/app/globals.css` puts a `font-size: max(1rem, 1em)` floor under every
`input`, `textarea` and `select` below `md`, which catches the control that
states no size at all and inherits one — the case that actually shipped, an
invisible `<input type="date">` over the entry form's date row picking up the
`text-sm` that `SheetContent` sets on everything inside it. The floor lives in
`@layer base`, so any explicit `text-*` still outranks it and the amount
field's `text-[44px]` is untouched. What the floor cannot catch is a size
stated explicitly and stated too small, so
`src/components/ui/text-entry-size.test.ts` scans the source for exactly that
and fails the build. Note that the phone scale is a point larger than the
desk one, which makes `text-sm` 15px on a phone — still under the line, and
still a failure.

**Sheets and dialogs sit above the keyboard, not under it.** A phone keyboard
does not shorten the layout viewport; it slides over it. So anything positioned
against that viewport — a bottom sheet anchored to the bottom edge, a dialog
centred with `top-1/2` — keeps its place while the keyboard covers the lower
half of it, fields and submit button included. `useKeyboardInset` measures what
`visualViewport` has lost and `SheetContent`, `DialogContent` and
`AlertDialogContent` all spend it: the sheet lifts its `bottom`, the two
dialogs re-centre on what is left and cap their height. A new surface that
holds a field and positions itself by hand needs the same hook.
