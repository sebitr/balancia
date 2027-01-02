# Balancia architecture

Balancia is a privacy-focused, self-hosted alternative to Splitwise: a single
Next.js application (modular monolith) backed by PostgreSQL, deployable with
one `docker compose up -d --build`.

## System shape

```
┌────────────────────────────────────────────────────────┐
│ Docker Compose                                         │
│                                                        │
│  ┌──────────────────────────────┐  ┌ ─ ─ ─ ─ ─ ─ ─ ─ ┐ │
│  │  app                         │    worker            │
│  │  migrate → Next.js + pg-boss │  │ migrate → pg-boss│ │
│  └──────────────┬───────────────┘   ─ ─ ─ ┬ ─ ─ ─ ─ ─  │
│                 │                        │(profile)    │
│                 └───────────┬────────────┘             │
│                             ▼                          │
│                     ┌──────────────┐  ┌──────────────┐ │
│                     │ PostgreSQL 18│  │ volumes:     │ │
│                     └──────────────┘  │ db-data,     │ │
│                                       │ uploads      │ │
└─────────────────────────────────────  └──────────────┘─┘
```

The default stack is **two containers**: the app runs the background jobs in
its own process, through the `register` hook in `src/instrumentation.ts`. The
`worker` service is a Compose profile, off unless an operator asks for it —
worth asking for when a job is heavy enough to be felt in request latency.

Both application containers run the **same image**; the command selects the
role (`web` or `worker`), and both call the same registrations in
`src/worker/run.ts`, so a queue added there is served whichever shape is
deployed. Each applies pending migrations in its entrypoint before starting,
serialised by a PostgreSQL advisory lock, so there is no separate migration
container to sequence. There are no microservices and no Redis — background
jobs are queued in PostgreSQL through pg-boss.

`RUN_WORKER_IN_WEB` is what selects between the shapes; it defaults to true,
and a deployment that turns the `worker` profile on sets it to false so the two
do not both subscribe. See [environment.md](environment.md#background-jobs).

## Repository layout

- `src/app` — routes, layouts, route handlers, Server Actions. Thin: validate
  input, resolve the actor, call a domain service, render.
- `src/proxy.ts` — Next.js 16's `proxy` convention (the former `middleware`).
  Runs on the Node.js runtime for every request: strict CSP with a per-request
  nonce (hashes for the prerendered `/offline`), and origin validation. The
  routes that take a file are left out, because Next holds a copy of every body
  that passes through it; `src/lib/security/upload-route.ts` does its work there.
- `src/modules/<domain>` — business logic per domain (`activity`,
  `attachments`, `auth`, `backup`, `balances`, `categorization`, `currencies`, `demo`,
  `expenses`, `exports`, `groups`, `guests`, `imports`, `join`,
  `notifications`, `payouts`, `profile`, `receipts`, `recurring`, `reminders`,
  `settlements`, `telemetry`). Each module owns its schemas (zod), services
  (transaction boundaries), repository queries and tests.
- `src/lib/db` — Drizzle schema, client, migration helpers.
- `src/lib/jobs` — pg-boss wiring shared by web and worker processes.
- `src/lib/storage` — receipt storage adapters (local disk, S3-compatible).
- `src/modules/backup` — encrypted cloud backup: the `age` encryption, `rclone`
  as the transport, the schedule and the run, restore. Its own page is
  [cloud-backup.md](cloud-backup.md).
- `src/lib/push` — Web Push: VAPID signing and RFC 8291 payload encryption.
- `src/lib/security` — authorization context, guest sessions, rate limiting,
  token hashing, headers.
- `src/lib/offline` — the offline outbox: queued writes, replay, and the
  IndexedDB snapshot the PWA reads when there is no network.
- `src/modules/live`, `src/lib/live` — telling an open page that somebody else
  changed the group: the count and the streams on the server, the listening in
  the browser. Its own page is [live-updates.md](live-updates.md).
- `src/lib/ocr`, `src/lib/doc-scan`, `src/lib/semantic` — on-device receipt
  reading: text extraction, page detection and dewarping, and the model behind
  semantic categorisation.
- `src/lib/metrics`, `src/lib/analytics`, `src/lib/telemetry` — Prometheus
  metrics, Umami events, and opt-in telemetry transport.
- `src/components` — presentational and interactive React components.
- `src/worker` — the background jobs. `run.ts` holds the queue subscriptions
  and schedules and is loaded by both shapes; `index.ts` is the standalone
  process wrapper the optional `worker` container runs, with `heartbeat.ts`
  for its healthcheck. In the web process, `supervise.ts` retries a worker that
  failed to start and `shutdown.ts` drains it on SIGTERM. Subscriptions only —
  it calls the same domain services as interactive requests.
- `tests` — integration tests (real PostgreSQL) and Playwright journeys.
- `drizzle` — committed SQL migrations (generated by drizzle-kit, reviewed).

### Enforced boundaries

- UI components never query PostgreSQL. Server Components load data through
  module services; domain modules are `server-only` and lint-restricted from
  importing React/Next. A domain read worth sharing across one render goes
  through `oncePerRender` in `src/lib/render-memo.ts` instead — React's
  per-render `cache`, which calls straight through outside a render and so
  needs no request context.
- Route handlers and Server Actions validate input with zod, resolve an
  `Actor` (user session or guest session), authorize through
  `src/lib/security/authorization.ts`, then call services.
- Services own PostgreSQL transactions. Financial writes and their activity
  events commit in the same transaction.
- Repository helpers scope every query by `groupId` — records are never
  fetched by bare ID and authorized afterwards.

## Key decisions

| #   | Decision                                                                                       | Rationale                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --- | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Next.js 16 App Router, Turbopack builds                                                        | Current stable; Server Components load data on the server, client JS stays small.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 2   | Modular monolith, one image, role-per-command                                                  | Self-hosting simplicity; no service mesh to operate.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 3   | Money as integer minor units (`bigint` in PostgreSQL and TypeScript)                           | No floating point for money, ever. JSON boundaries use strings to avoid JS precision loss.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4   | Exchange rates as PostgreSQL `numeric`, decimal.js in application code                         | Exact decimal arithmetic; rates are frozen per expense, never recalculated retroactively.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5   | Largest-remainder allocation with stable participant ordering                                  | Deterministic splits that always sum exactly to the total.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6   | First-party authentication: scrypt passwords, hashed DB sessions, own WebAuthn state machine   | A self-hosted app must not depend on an auth vendor with a commercial tier. Only the WebAuthn _protocol_ (CBOR/COSE, signature verification) is delegated, to `@simplewebauthn/server` — MIT, no paid tier.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 7   | Guest access via opaque 256-bit invite tokens, only SHA-256 hashes stored                      | Link holders act as the invited participant; tokens are revocable, optionally expiring, rate limited, and never logged.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 8   | pg-boss (PostgreSQL-backed) for recurring expenses and imports                                 | Background processing without Redis; idempotency via a unique `(recurring_expense_id, occurrence_date)` constraint.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 9   | Drizzle ORM + drizzle-kit with committed SQL migrations                                        | Reviewed migrations applied by the image entrypoint at startup, serialised by an advisory lock; no schema push in production.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 10  | Serwist in “configurator” mode (`serwist build` after `next build`)                            | Turbopack-compatible PWA build; the service worker never caches auth endpoints or mutations.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 11  | Storage adapter interface with local-disk default, optional S3 driver                          | Receipts persist in a named volume; metadata in PostgreSQL, binary content on disk/S3.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 12  | Secrets generated into `.env` by `scripts/bootstrap.sh`, not baked in                          | No fixed shared secret ships in the repository, and the operator holds the only copy in a file they can see and back up.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 13  | pino structured logs with redaction; telemetry off by default, opt-in, aggregated and coarse   | Privacy by default; correlation IDs for requests/jobs/imports. Nothing is sent from a self-hosted installation unless an administrator switches it on, and then it is one bucketed weekly report with no installation identifier — see `docs/telemetry.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 14  | AGPL-3.0-or-later                                                                              | Network copyleft matches the self-hosted, community-owned goal.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 15  | Husky/lint-staged omitted                                                                      | CI runs lint/typecheck/tests on every push; local git hooks add setup friction without adding safety.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 16  | Categorization is deterministic rules first, an optional local model second                    | Rules answer instantly, are readable, testable and extensible in a data file, and need no download. The embedding model is opt-in, runs in the browser against files this instance serves, and never decides alone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 17  | Web Push implemented on `node:crypto`, no push library                                         | The protocol is a small, fully specified amount of code (ECDH + HKDF + AES-128-GCM, and an ES256 JWT), and it is testable against its own round trip. A dependency here would add a supply chain to audit for ~200 lines. Payloads are encrypted end to end, so the relaying push service never sees content.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 18  | The notifications table is both the inbox and the push outbox                                  | The row is written in the change's own transaction, so the inbox can never announce something that rolled back; `pushed_at` is claimed with an UPDATE, which makes delivery exactly-once whether it is the queued job or the sweep that gets there first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 19  | Sign in with Apple implemented on `node:crypto`, no OIDC client                                | Decision 17 again, and the same maths: one ES256 assertion to sign and one RS256 token to verify against a published key set, testable against its own round trip. A general OIDC client brings discovery, session handling and a dozen grant types nothing here uses. The algorithm is pinned rather than read from the token, which is what the alg-confusion attacks need.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 20  | An Apple identity claims an existing account only when both sides verified the address         | Linking on an email match alone would let anyone who can register with an address they do not own inherit the account of whoever later arrives through Apple — and on an instance with no SMTP, nothing is ever verified, so that is every account. The fallback is to sign in as you already can and link deliberately, which needs no trust in the match at all.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 21  | Telemetry is a first-party abstraction, not an analytics SDK                                   | An SDK would be a dependency with the ability to send whatever it liked, and its presence would make "we collect nothing by default" a claim about somebody else's code. What is here instead is one named function per event, each taking literal-typed fields, so `telemetry.expenseCreated(expense)` does not compile — the guarantee is a type error at the call site rather than a policy in a document.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 22  | No installation identifier, and the retention analytics that would need one are given up       | An identifier that persists across reports is the difference between statistics and a record of a particular server, and every system that has one eventually finds a reason to join something to it. The cost — no distinct-install count, no upgrade-versus-new-install distinction — is accepted and documented rather than worked around.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 23  | The telemetry collector is the same application in a different role                            | `TELEMETRY_RECEIVER=true` is the whole of it. The receiving side is therefore readable in the same repository as the sending side, reuses the schema definition so the two cannot drift, and can be run by any fork that wants its own — rather than being a private service whose behaviour has to be taken on trust.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 24  | Local metrics are a hand-written Prometheus exposition, not a metrics library                  | Decision 17 again: the text format is short and fully specified, and the audience is one operator scraping their own server. The rule that pays for itself is that every label value is a literal from the source — a route template, a queue name — so no identifier can reach a label and cardinality is bounded by construction.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 25  | The first registered account is the instance administrator                                     | Telemetry is the first setting Balancia has had that belongs to the whole installation rather than to a group, and there was no role for it. On a self-hosted deployment the first account is the operator's, so it gets the flag; there is no way to ask for it and no UI that grants it. "First" is decided by a trigger on `users` under a transaction-scoped advisory lock, not by the code that writes the row: a subquery in the INSERT let two overlapping first signups both see an empty table, and a signup path that wrote its own row (Apple's) never claimed it at all. Group ownership grants nothing here — the owner of a group is not the owner of the server.                                                                                                                                                          |
| 26  | Onboarding asks for identity only; everything else is asked after the balance is on screen     | Each field in front of an account costs completions, and currencies, notation, notifications and payout details are all answerable later — several of them better later, at the moment they pay off. They live on a skippable "Finish setting up" list at the end of a personal invitation, and in settings; a group's shared link asks none of them and ends in the group. The route through onboarding is derived from the arrival rather than stored, because a hand-maintained screen order is where this goes wrong.                                                                                                                                                                                                                                                                                                                |
| 27  | A passkey signup creates the account only once the authenticator has answered                  | The obvious order — write the user, then attach the credential — leaves an abandoned ceremony owning an email address with no password and no passkey, which nobody can sign in to and nobody else can register. So the pending name and address wait on the `webauthn_challenges` row, which already expires in five minutes and is already single-use, and the account and its first credential are written in one transaction.                                                                                                                                                                                                                                                                                                                                                                                                        |
| 28  | Six-digit codes are never looked up by their own hash, and are rate limited per address        | A link token carries 256 bits and can be found by its digest; a code carries under twenty and cannot. The account is established first and the code checked against that account alone, its digest is peppered with the account id so the hash of `000000` matches no row, the comparison is timing-safe, and attempts are capped per address rather than per IP so nobody can spend a stranger's allowance. A code-only account can sign in with a code, which is no weaker than the password reset that already turns inbox access into account access.                                                                                                                                                                                                                                                                                |
| 29  | A payment QR is built for the account's own scheme, or not at all                              | The Swiss QR-bill and the EPC Girocode do not compete: a Swiss banking app reads the first and not the second, and the rest of SEPA the other way round, so the IBAN's country decides and there is no fallback between them. Refusing is the common case and a real answer — a Swiss account with no address on file, a QR-IBAN whose bank issues per-invoice references nobody here can mint, a debt in a currency neither standard carries. What people do with a payment QR is trust it, so one that cannot be built correctly is not built.                                                                                                                                                                                                                                                                                         |
| 30  | The sign-in field arms a conditional WebAuthn request, and re-arms an expired challenge once   | A discoverable credential kept behind a button is one most returning readers never press, so the page arms it conditionally too — into the email field's own autofill dropdown, over the options the button fetches. Mediation is a client-side flag; the server is not told which asked. What changes is failure: the request is open on a page nobody has touched, so an abort is silent, and the five-minute challenge, which a sign-in page left open outlives, is re-fetched rather than reported. Once, so a server refusing every one cannot loop. It also gives way: a page gets one request at a time and the newest wins, so the field never arms while the button's prompt is open, which it would close.                                                                                                                     |
| 31  | One WebAuthn user handle per account, and never a partial answer to the Signal API             | The handle is what a password manager groups its list by, and Balancia was minting two: a random one for a passkey signup, thrown away with the challenge row, and the account id for anything added from settings — so one login could appear as two entries. It is now a column, minted with the account and adopted from the ceremony that promised it. The rule that follows matters more: `signalAllAcceptedCredentials` **deletes** every credential under a handle that the list it is given omits, so an account holding a credential whose handle is unknown is not described at all rather than described partially. Those rows are repaired from the assertion's own `userHandle` at their next sign-in, which is the only surviving copy — a backfill would have to guess, and a wrong guess throws away somebody's passkey. |
| 32  | A passkey is created silently after a password sign-in, but never for somebody who removed one | Conditional creation is the only thing that moves passkey adoption without a screen asking people to consider their authentication strategy on the way to splitting a dinner bill, and the password manager announces the save in its own words, so nothing here does. The exception is the whole design: firing on every sign-in meant somebody who went to settings and removed a passkey got another minted seconds after their next password, invisibly. Removing one stamps the account and the unasked-for ceremony stops for good — no expiry, because "no" said once is said. The button still works; pressing it is a fresh decision.                                                                                                                                                                                           |
| 33  | Earlier versions are kept on the server, readable by it, and called nothing like a backup      | The cloud backup protects a group from the server; most mistakes are a person's, and the server is where the group already is. A version is the export with addresses removed, written only when its hash moves, on the group's own night, and pruned to 30 days and 12 months — no yearly tier, because a readable copy of every group kept for good is not a default anyone can defend. A copy is the cloud restore's restorer, never a second one, and asks the members still in the group rather than linking them: the version keeps no account ids, and a person says yes for themselves.                                                                                                                                                                                                                                          |
| 34  | Open pages hear of changes over `LISTEN`/`NOTIFY` and server-sent events, and are offered them | The notice is sent by the statement that writes the activity row, so it leaves on commit or not at all, and PostgreSQL is already there: no Redis, no socket server. For what was saved, what travels is a count, never a name or an amount, and the page moves only when its reader says so. An entry somebody is still writing is a row that expires in a minute, read for each listener after the same checks. See [live-updates.md](live-updates.md).                                                                                                                                                                                                                                                                                                                                                                                |
| 35  | Single sign-on is OpenID Connect on `node:crypto`, in a file of its own                        | One grant (authorization code with PKCE) and one signed token to check against a published key set, as in decision 19. The algorithm comes from a fixed list of RSA and elliptic-curve ones and the key has to match it, so neither `none` nor an HMAC can be nominated by a token. Apple's file is left alone: its endpoints, algorithm and client authentication are all fixed, and the provider's here are discovered.                                                                                                                                                                                                                                                                                                                                                                                                                |
| 36  | A single sign-on identity follows Apple's linking rule, with one refusal more                  | Both go through `signInWithIdentity`: an identity is its provider, issuer and subject, and claims an existing account by address only when both sides verified it. An account that already has a subject at this issuer is not claimed by another one: a directory can hand a departed person's address to somebody new.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## Domain model (overview)

- **Identity**: `users` (scrypt `password_hash`, nullable so an account can be
  passkey-only; `users.first_session_at` records that somebody once got in,
  which the sessions stop saying when they expire and are deleted, and
  `users.last_shown_locale` the language they last signed in to, for a push or an
  email to somebody who chose none), `sessions`
  (random token, only its SHA-256 hash stored),
  `passkeys` (WebAuthn credential, public key and signature counter, the user
  handle it is filed under and the AAGUID naming the provider it lives in;
  `users.passkey_removed_at` records that somebody took one off, which is what
  stops the silent upgrade re-creating it),
  `webauthn_challenges` (server-issued, single-use, five-minute lifetime; a
  `signup` challenge also carries the name and address of the account it will
  create, so that an abandoned ceremony leaves nothing behind rather than an
  address owned by a row with no credential),
  `app_sign_in_codes` (what the browser hands the iPhone app at the end of a
  sign-in: single-use, two-minute lifetime, hashed, bound to a secret the app
  kept and to the browser session that approved it),
  `verification_tokens` (email confirmation, password reset, email change, and
  the two six-digit codes, all hashed; an email change carries its target
  address on the token rather than on the account, so an unconfirmed request
  leaves nothing behind) and
  `oauth_identities` (an external provider's stable subject, unique per
  provider, so an account can have a password, passkeys, an Apple link, a single
  sign-on link, or any combination).
  `payout_methods` (per account, or per guest place while no account is on it;
  ordered, one row per method) says how somebody wants to be paid back; it is read only for people the reader owes money to —
  a guest on an invitation link included, since a group has to be able to pay
  a member who is owed — never for an API key, whose settle-up read carries no
  payout hints, and never included in a group export, because it belongs to the
  person rather than to the trip. `payout_addresses` goes no further than the
  Swiss QR-bill payload it exists for; no reader is sent it as a field.
  `participants` are group-scoped identities, optionally linked to a user
  (`user_id` nullable). Guests are participants without a linked user who
  authenticate through invite tokens → guest sessions. A guest reader is sent
  no participant's `email` or `user_id` — only whether each one has an
  account — on the web and over the API alike.
- **Groups**: `groups` (currency mode `separate` | `converted`, optional base
  currency, timezone, archived timestamp, and — for a group a guest started —
  the creator's seat) and `group_members` (owner/member roles) for registered
  users.
- **Expenses**: `expenses` + `expense_payers` (multiple payers) +
  `expense_shares` (final integer allocations, plus the original split input
  metadata so edits can restore the chosen method). Soft-deleted via
  `deleted_at`. Converted groups freeze `exchange_rate`, its source and
  timestamp, and the deterministically rounded converted amount.
- **Settlements**: dedicated `settlements` table (payer → recipient, amount,
  currency, optional conversion) — they affect balances but are not expenses.
- **Recurring**: `recurring_expenses` templates + `recurring_occurrences`
  uniqueness table that makes generation idempotent.
- **Imports**: `import_runs` + `import_rows` staging with row fingerprints for
  duplicate-free retry.
- **Attachments**: `attachments` metadata (storage key, MIME, size, checksum);
  binary content lives in the storage adapter.
- **Categorization**: `expense_category_mappings` remembers the category a
  group or a user chose for a merchant, written in the same transaction as the
  expense that taught it. The rules themselves are code
  (`src/modules/categorization`), not data — see `docs/categorization.md`.
- **Receipt scanning**: no schema at all. Reading a receipt is a browser-side
  operation whose output is a proposal, and the only thing persisted is the
  expense the user confirms — plus, if they ask for it, the image through the
  ordinary attachment flow. The rules are code (`src/modules/receipts`) and the
  models are operator-installed files — see `docs/receipt-scanning.md`.
- **Activity**: append-only `activity_events` written in the same transaction
  as the financial change. The Activity screen carries a Restore on the latest
  deletion of an expense, a repayment or a recurring expense that is still
  deleted, and on the latest removal of a person who is still removed — the
  same restore the Undo toast calls, so neither is recoverable only inside
  that toast's eight seconds. Each is offered only to a reader whose role may
  make that restore, which for a person is the owner. Which rows qualify is
  worked out for the whole page in one query (`findRestorableDeletions`); a
  deletion that was half of a change of type records `replacedBy` and is not
  offered, since restoring it would count the same money twice. What its line
  carries instead is **Change back** (`findReversibleConversions`,
  `undoConversion`): the old entry returns with its receipts and comments, and
  the one written in its place goes, in one transaction. A repayment can hold
  neither, so this is also how those are reached again.

  The screen reads the log for a person, not row by row. Each event is stamped
  with `clock_timestamp()`, not the transaction's `now()`, so what one
  transaction wrote keeps the order it was written in. `listGroupActivity`
  then folds a change of type — the repayment created and the expense deleted,
  one act — into the entry that stands, carrying the deleted one as `replaces`
  (`foldConversions`, paired by `replacedBy`, and for older rows by the same
  instant and author); fills in the two people of a repayment event that never
  recorded them, from the repayment row; and gives an event written by the
  worker the seat of the account that started it. `raw: true` skips all of
  that, and is what the mobile API serves. Events record people by id, and the
  page's names are looked up once (`namesInActivity`): the actor is printed as
  the group knows them now, not by the label the event kept. What an edit
  changed is recorded as field names (`changed`, never the values) beside the
  figure and name it had before, so the line can say "changed the amount from
  … to …" — see `changedFields`, which does not count what a change of the
  total rescales on its own.

- **Earlier versions**: `group_snapshots` keeps a group as it stood at the
  end of a day it changed — its export (`assembleGroupExport`) with every
  e-mail address set to null, gzipped into a `bytea`, beside the day it stands
  for in the group's own zone (`covers_day`), a SHA-256 of the content and the
  entry count the list shows. `snapshot.sweep` runs hourly and queues one
  `snapshot.take` per group whose clock reads 03:00; the take writes only when
  the hash moved, then prunes by `selectVersionsToPrune` (the newest of each of
  the last 30 days and of each of the last 12 months, and always the newest).
  A row belongs to a live group (`group_id`) or to a deleted one
  (`deleted_group_id`), never both and never neither (a check constraint),
  and cascades with whichever it belongs to. `deleteGroup` is a hard delete of
  the group, but in the same transaction `holdDeletedGroupVersions` takes a
  final version if the group changed since its newest, inserts a
  `deleted_groups` row (the former group's id, name and zone, the deleting
  account with `ON DELETE CASCADE`, that account's own place id, and an
  `expires_at` 30 days on) and moves the versions onto it. Nothing is held when
  the switch is off or the group has no version; `deleteAccount` deletes a
  group left with nobody directly, so it is never held. The maintenance sweep
  deletes expired rows (`pruneDeletedGroups`), and the versions with them. A
  copy is made by the cloud restore's own
  restorer (`restoreGroupAsCopy`), whose `alsoWrite` hook writes, in the same
  transaction, a request into the copy for each member still in the original
  (`guest_invitations.copy_of`) and a `group.copied` line in the original.
  `instance_settings.group_snapshots_enabled` stops new versions; those kept
  stay and age out. These are not backups: the server can read them, and they
  live in the same database. See `docs/design/group-snapshots.md`.

- **Notifications**: `notifications` is one row per person told about one
  event — the in-app inbox, and the outbox push delivery claims through
  `pushed_at`. `email_due_at` is when the few kinds that ask something of the
  reader are emailed if still unread, and `users.notification_emails_after`
  keeps that to one an hour. `push_subscriptions` holds the browsers that agreed to receive
  push; `notification_preferences` and `notification_group_mutes` are the two
  switches, and both suppress the row rather than hiding it after the fact.
  Only registered users are reachable: a guest is a link holder with no
  account, so an unlinked participant is simply not a recipient.
- **Exchange rates**: `exchange_rate_quotes` caches what an optional external
  provider answered, per (provider, base, quote, day). It is a cache and
  nothing more — every rate that matters is frozen on its expense, so the table
  can be emptied without moving a single balance.

## Balance engine

`src/modules/balances` derives net positions per participant from payer
contributions, expense shares and settlements — deleted expenses excluded.
`separate` groups produce one balance list per currency; `converted` groups
produce base-currency balances, plus one list per currency whose rows arrived
with no rate — an import or a restored backup — which are never counted in the
base at face value. The engine guarantees Σ(balances) = 0 per
currency and produces a deterministic greedy simplification (largest debtor →
largest creditor) that is presentation-only: it never alters recorded history.

A group's rows are read at most once per server render, through `oncePerRender`,
however many loaders on the screen ask for its balances — the group overview and
its reminder list, the settle-up plan and the same list, the join screen's
summary and its claimable names, a member's position and their statistics. The
statistics are about the same entries the balances are, so they work from the
same rows (`loadLedgerRows`), put in the group's currency by the same function
(`ledgerOf`). Only the pure assembly runs per caller. The memo lives exactly as
long as one render: the render Next.js runs after a Server Action starts from
nothing, and the action itself, route handlers and the worker run outside any
render and read every time. A caller passing its own handle (a transaction)
always reads for itself. The home screen does not read the rows at all:
PostgreSQL sums what each person paid and owes per currency
(`loadBalancesForGroups`), and the engine turns those totals into balances, so
the cost of the read does not grow with a group's history in this process. It
skips archived groups, whose figures nothing shows. That overview is itself
computed once per render (`loadHomeOverviewOnce`), so Home and the sidebar
beside it share one; the command palette reads only the groups whose name
matches (`loadPositionsAmong`) and, for transactions, searches the group it is
in or, from Home, a short page of each open group's; and a device whose window
was last below `lg` is drawn without the sidebar's list and the group header's
counts, which it never shows (`src/components/layout/narrow-window.ts`).

A link to a group in the sidebar or on Home is an `IntentLink`
(`src/components/ui/intent-link.tsx`), which prefetches when the pointer or the
focus reaches it rather than for being in view. Prefetching a group renders its
shell, the sidebar's list included, so a plain `Link` per group made one visit
read every balance once for each group on the screen. A touch screen, which has
no hover to wait for, still prefetches in view. The strings a group's screens
need, most of what its shell weighs, are in the layout every group shares
(`src/app/groups/layout.tsx`), which the router fetches once: about 40 kB for the
first group and 7 kB for each one after it.

A screen that converts in passing asks for a rate with `skipIfFailing`: for a
minute after the provider had none to give, it is not asked again. A form or
the worker always asks.

## Security model

- Central authorization: every group-scoped read/mutation resolves the actor
  (user membership or guest session participant) before touching data;
  queries are scoped by the authorized group ID. The group layout and the page
  under it both authorize, through `requireGroupAccess`, which answers the same
  group and the same archived-group flag once per render — the same lifetime
  as the balance memo above. `authorizeGroup` itself remembers nothing. The live
  stream asks it again each time it says something, because it outlives the
  request that opened it.
- Authentication: scrypt password hashing (N=2¹⁷, r=8, p=1) from Node's
  standard library; sign-in is constant-time with respect to account existence
  and returns one message for every credential failure. Session and invitation
  tokens are 256-bit random values stored only as SHA-256 hashes.
- CSRF: Server Actions are origin-checked by Next.js, `proxy.ts` adds an origin
  check for route handlers, and cookies are `HttpOnly`, `SameSite=Lax`,
  `Secure` when the public URL is HTTPS.
- Two kinds of invite link, with deliberately different power. A _guest
  invitation_ names one participant: holding it means acting as that person, so
  it is exchanged at `/join/[token]` for a separate guest-session token and the
  link can be revoked independently of the sessions derived from it. A _group
  join link_ (`group_join_links`) names only a group, so whoever opens it has
  not been identified yet; `/join/g/[token]` puts that token straight into a
  short-lived cookie and every read re-resolves it by hash, which means
  revoking the link ends every in-flight join at once because no derived
  credential outlives it. Both leave the token out of the address bar, history
  and referrers by redirecting to a token-free URL. A group join link opened by
  somebody already signed in runs the same screens: only the account question
  drops out of the flow, because they walked in holding the answer. Somebody
  already in the group is sent to the group instead — there is nothing to join.
- Both join routes answer a link-preview crawler with a document rather than a
  redirect, so a link pasted into a chat app renders as the group's name, its
  icon and its accent instead of as a naked URL to a domain nobody has heard
  of. Recognition is an allowlist of user agents (`lib/link-preview.ts`), so
  anything unrecognised gets the redirect it has always got. The preview spends
  nothing — no cookie, no guest session, no "last used" stamp, and no arrival in
  the group's history, which the personal link used to record every time a
  crawler followed its redirect. A link that no longer resolves describes only
  the app. The picture comes from `/join/og/<accent>/<icon>`, a path holding no
  token and no group id, so the image a crawler caches on somebody else's CDN
  says nothing the bubble was not about to show; the group's _name_ travels in
  `og:title`, which only a holder of the token is served.
- The group join link is the one token stored in a form the server can read
  back, because group settings has to show the live link weeks after minting it
  — a link that can only be seen once has to be replaced to be shared with a
  sixth person, invalidating it for the five who already have it. Lookups are
  still by SHA-256 hash; alongside the hash sits an AES-256-GCM ciphertext
  under a key derived from `AUTH_SECRET` by HKDF (`lib/security/secret-box.ts`),
  so a dump of the database alone still yields no working links. A ciphertext
  that does not open — rotated secret, edited row, a link minted before the
  column existed — reads as "cannot be shown", never as an error.
- Claiming a name is decided by the database, not by a prior read: the link
  from participant to user account is an `UPDATE … WHERE user_id IS NULL`, so
  two people racing for the same name cannot both be told they won. Every
  claim — the guest cookie's, the app's `POST /api/join/<token>`, a name picked
  from the group link — retires the seat's personal links and their sessions
  in the same transaction, and a seat with an account never resolves as a
  guest again whatever its link row says.
- A group started by a guest has no owner until its creator makes an account.
  `groups.created_by_participant_id` records the seat it was started from, and
  only a claim of that seat makes an owner; while nobody owns the group, the
  group link neither lists that seat nor lets anybody take it, as a guest or
  with an account.
- Closing an account (`deleteAccount`) promotes the longest-standing member of
  a group it owned, and deletes a group left with nobody — where nobody means
  no member and no participant holding a live guest link. A group a guest is
  still using is kept, with no owner. A group deleted this way takes its
  earlier versions with it at once, and the deleted groups the account was
  holding for their 30 days go with the account.
- Rate limiting: PostgreSQL-backed fixed-window limiter on sign-in,
  registration, password reset and change, sign-in codes, email change and both
  kinds of link redemption. Where what is being spent belongs to somebody, the
  bucket is keyed on them as well as on the caller: password sign-in on the
  address typed, a password change and an email change on the account, reset
  and code mail on the inbox it goes to. The client address is counted from the
  right of `X-Forwarded-For` (`TRUSTED_PROXY_HOPS`), and an IPv6 client by its
  /64 (`lib/security/client-address.ts`), at the one place a key is formed;
  sessions and logs keep the full address. Reset and code mail is issued and
  sent from `after()`, so the answer takes the same time whether or not the
  address has an account.
- Account recovery and email change: single-use hashed tokens, opened from a
  link and consumed exactly once. An email change is announced to the old
  address at request time, before it can take effect, and only completes when
  the new address is confirmed: at once in a browser signed in to that account,
  and by a button in any other. Both end everything a borrowed session can have
  left behind — sessions, API keys, assistants, mailed links, push devices —
  and hold cloud backups for the owner to confirm; they keep passkeys and
  linked outside accounts. That list is one function, `endBorrowedAccess` in
  `modules/auth/address-proof.ts`, and anything new that outlives a session
  belongs in it. Neither is offered on an instance with no SMTP configured.
- Email confirmation: the same kind of token. Opening the link verifies the
  address and starts a session only in the browser that registered — the one
  holding the registration cookie for the password now on the account
  (`modules/auth/registration-browser.ts`, sealed with `lib/security/secret-box.ts`
  and scoped to `/verify-email`). Elsewhere it takes that password, typed, to do
  either, so a forwarded link cannot sign somebody else's browser in and claim
  the guest seat it holds, and an account begun again at the same address by
  somebody else is not confirmed for them by the inbox's owner. `verifyEmail`
  compares the password in the transaction that spends the link.
- The page that asks, for both links (`modules/auth/mailed-link.ts`): the
  mailed address stays a route handler, since a page and a handler cannot share
  a path and only a handler can set cookies. It checks the token without
  spending it, puts it in a cookie scoped to the one page and redirects there,
  `/verify-email/confirm` or `/confirm-email/confirm`. The page posts the token
  back from its own form — with the password for a new account, alone for a
  change of address — and the token is spent in the same transaction as the
  change it makes, so a second press finds the work done and says so. The pages
  use the sign-in screens' shell without their page counter.
- The first proof of an address — reset link, sign-in code or confirmation
  link — removes every passkey, linked outside account, API key, pending email change,
  session, cloud backup, push device and payout detail the account held before
  it (`modules/auth/address-proof.ts`). A
  passkey signup takes its address on trust, and without this whoever typed
  somebody else's address kept a way into the account after its owner had
  recovered it.
- A passkey that is the account's only credential must have verified its
  holder: user verification is required at a passkey signup and at any sign-in
  to an account with no password.
- Strict security headers + CSP via `proxy.ts` (Next 16's middleware
  replacement).
- Uploads: content-sniffed MIME allowlist (JPEG/PNG/WebP/GIF/PDF), size
  limits counted on the bytes that arrive, a per-group storage ceiling, random
  object names, authorization on download, no public uploads directory.
  Photographs are redrawn in the browser before upload, which drops their EXIF
  block. Objects are removed with their rows, including when a group is
  deleted.
- WebAuthn: explicit `WEBAUTHN_RP_ID`/origin configuration validated at boot;
  HTTPS required outside localhost.
- Instance administration: `users.is_admin`, held by the first account
  registered, which a trigger on `users` decides for every path that writes
  one. It governs deployment-wide settings only — today, telemetry — and
  grants nothing inside anybody's group.

## Telemetry and metrics

Two separate systems, neither of which is on by default:

- **Product telemetry** (`src/lib/telemetry`) records typed events as local
  counters, and — only if an administrator opts in — sends one bucketed
  weekly report with no installation identifier. `docs/telemetry.md` is the
  complete field list and the reasoning.
- **Operational metrics** (`src/lib/metrics`) are exact, local and never
  transmitted: Prometheus text at `/api/metrics`, off unless the operator asks
  for it.

See `docs/` for self-hosting, backup/restore, environment reference, telemetry
and data migration guides.
