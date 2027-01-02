# Telemetry

Balancia collects no telemetry from self-hosted installations by default.
Administrators may opt in to sending coarse anonymous product-usage statistics.
Telemetry does not contain financial data, user-generated content, personal
identifiers, IP addresses, hostnames, or instance URLs, and administrators can
preview the payload before it is sent.

That paragraph is the whole claim, and the rest of this document is what backs
it: the exact fields, where they come from, what enforces the absence of
everything else, and how to switch it all off — or replace it.

---

## 1. Why Balancia has telemetry at all

A self-hosted application has no idea what it is. Nobody can see which features
are used, which are never touched, which PostgreSQL and CPU architectures need
supporting, or whether an option added two versions ago found anybody. The
alternatives are guessing, or asking on the issue tracker and hearing from the
handful of people who read it.

What that does **not** justify is knowing anything about the people using it.
The design here starts from the assumption that Balancia holds the most
sensitive ordinary record a group of friends keeps — who paid for what, and who
owes whom — and that none of it is any of the project's business. Everything
below follows from that.

It also follows that telemetry is worth having only if it is honest. Software
that says "anonymous statistics" and sends an installation identifier is worse
than software that sends nothing, because it spends trust it did not earn.

---

## 2. Defaults

|                                            | Self-hosted default                        |
| ------------------------------------------ | ------------------------------------------ |
| Anonymous usage statistics                 | **off**                                    |
| Anonymous crash reports                    | **off**                                    |
| Local product counters                     | not recorded until usage statistics are on |
| Public-page counts (§17)                   | **never** — the project's own site only    |
| Local operational metrics (`/api/metrics`) | **off**, and never transmitted             |
| Collector (`TELEMETRY_RECEIVER`)           | **off** — routes answer 404                |

Nothing about an upgrade changes this: the switches are stored, both default to
false, and a migration never sets either.

The table above is what an install does when nobody has said otherwise. A
deployment can start with the switches on by setting `TELEMETRY_DEFAULT=true`
(§8), which `scripts/bootstrap.sh` asks about; the first three rows then read
"on from first run", and the others are unaffected.

There are two authorities and they are not equals:

- The **deployment** sets a ceiling with `TELEMETRY_MODE`, which can only ever
  forbid, and the position the switches start in with `TELEMETRY_DEFAULT`.
- The **administrator** sets the state within that ceiling, in the UI. Their
  answer is stored with a timestamp and is the answer from then on — the
  deployment's default is never consulted for that switch again, including
  when the answer is "off".

Effective state is the intersection. This is why an operator can hand out
`TELEMETRY_MODE=off` in a fleet and know it holds whatever anyone clicks.

What this document stopped promising when `TELEMETRY_DEFAULT` was added, since
it is a weaker claim than the one that used to be here: an environment file
_can_ start an instance with reporting on. What it cannot do is override an
administrator who has answered, or survive one answering afterwards. If someone
else set this installation up for you, the administration page shows the live
state rather than the configured one, and turning a switch off there is final.

---

## 3. Exactly what is collected

### The weekly usage report

One request a week, when an administrator has switched usage statistics on.
Every field, with its complete range of possible values:

| Field                             | Values                                                                     |
| --------------------------------- | -------------------------------------------------------------------------- |
| `schema`                          | `1`                                                                        |
| `version`                         | The running Balancia version, e.g. `1.8.2`                                 |
| `deployment`                      | `docker-compose` \| `docker` \| `standalone` \| `development` \| `unknown` |
| `database`                        | `postgresql`                                                               |
| `architecture`                    | `amd64` \| `arm64` \| `other`                                              |
| `instanceAge`                     | `0-7d` \| `8-30d` \| `31-90d` \| `91-180d` \| `181-365d` \| `365d+`        |
| `users`                           | `0` \| `1` \| `2-5` \| `6-10` \| `11-25` \| `26-50` \| `51-100` \| `100+`  |
| `groups`                          | same ladder as `users`                                                     |
| `features.registrationOpen`       | boolean                                                                    |
| `features.email`                  | boolean — whether SMTP is configured                                       |
| `features.push`                   | boolean — whether a VAPID key pair is configured                           |
| `features.appleSignIn`            | boolean                                                                    |
| `features.exchangeRates`          | boolean — whether a rate provider is configured                            |
| `features.receiptScanning`        | boolean                                                                    |
| `features.semanticCategorization` | boolean                                                                    |
| `features.storage`                | `local` \| `s3`                                                            |
| `features.worker`                 | `in-web` (the default stack) \| `separate`                                 |
| `last7Days.*`                     | Bucket labels only — see below                                             |

Every entry under `last7Days` is one of
`0`, `1`, `2-5`, `6-10`, `11-25`, `26-50`, `51-100`, `101-250`, `251-500`,
`500+`:

`groupsCreated`, `expensesCreated`, `expensesUpdated`, `settlementsCreated`,
`recurringExpensesCreated`, `multiCurrencyExpenses`, `expensesWithReceipt`,
`receiptsAttached`, `ocrUses`, `splitwiseImportsStarted`,
`splitwiseImportsCompleted`, `passkeysRegistered`, `invitesCreated`,
`guestsJoined`, `splitMethods.{equal,exact,percentage,shares}`, and
`expenseParticipants` — a distribution whose keys are participant-count buckets
and whose values are count buckets. A split with adjustments is counted in
`expensesCreated` and in no `splitMethods` field.

That is the complete list. It is not a summary of a longer one.

### The crash report

Sent only if crash reports are separately switched on, at most one per error
class per hour and no more than 24 a day whatever happens:

| Field                                    | Values                                                                                                                                                       |
| ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schema`                                 | `1`                                                                                                                                                          |
| `version`                                | The running Balancia version                                                                                                                                 |
| `error`                                  | An error _class name_: `RecurrenceError`, `PostgresError_23505`, `SystemError_ENOSPC`, `UnknownError`                                                        |
| `component`                              | `server-action` \| `route-handler` \| `render` \| `scheduler` \| `job` \| `import` \| `notifications` \| `storage` \| `database` \| `telemetry` \| `unknown` |
| `deployment`, `database`, `architecture` | As above                                                                                                                                                     |

---

## 4. Exactly what is not collected

Not by policy — by construction. Each item below has nowhere to go: no field in
`src/lib/telemetry/schema.ts` can hold it, and no function in
`src/lib/telemetry/index.ts` accepts it as an argument.

Financial data: expense amounts, income and payment amounts, currencies of
individual expenses, balances, settlement amounts, exchange rates.

User-generated content: expense descriptions, merchant names, notes, comments,
group names, participant names, category names, receipt images, text read from
receipts, OCR output, attachment file names, anything from an imported
Splitwise file.

Personal identifiers: email addresses, usernames, display names, user IDs,
group IDs, expense IDs, participant IDs, session IDs, invitation tokens,
authentication tokens, authorization headers, cookies, passkey credentials.

Location and network: IP addresses, geographic location, timezone, locale,
instance hostname, instance URL, domain name, reverse-proxy details.

Request context: request bodies, query strings, full URLs, route paths with
values in them, stack traces, error messages, SQL statements, SQL parameters,
database connection strings.

And no installation identifier of any kind — see §16.

---

## 5. Example reports

A real weekly report from an instance with a handful of people:

```json
{
  "schema": 1,
  "version": "1.8.2",
  "deployment": "docker-compose",
  "database": "postgresql",
  "architecture": "arm64",
  "instanceAge": "91-180d",
  "users": "6-10",
  "groups": "11-25",
  "features": {
    "registrationOpen": false,
    "email": true,
    "push": true,
    "appleSignIn": false,
    "exchangeRates": false,
    "receiptScanning": true,
    "semanticCategorization": false,
    "storage": "local",
    "worker": "in-web"
  },
  "last7Days": {
    "groupsCreated": "1",
    "expensesCreated": "51-100",
    "expensesUpdated": "6-10",
    "settlementsCreated": "6-10",
    "recurringExpensesCreated": "1",
    "multiCurrencyExpenses": "11-25",
    "expensesWithReceipt": "11-25",
    "receiptsAttached": "11-25",
    "ocrUses": "6-10",
    "splitwiseImportsStarted": "0",
    "splitwiseImportsCompleted": "0",
    "passkeysRegistered": "1",
    "invitesCreated": "2-5",
    "guestsJoined": "2-5",
    "splitMethods": {
      "equal": "26-50",
      "exact": "2-5",
      "percentage": "6-10",
      "shares": "1"
    },
    "expenseParticipants": { "2-5": "51-100", "6-10": "2-5" }
  }
}
```

A crash report:

```json
{
  "schema": 1,
  "version": "1.8.2",
  "error": "RecurringExpenseGenerationError",
  "component": "scheduler",
  "deployment": "docker-compose",
  "database": "postgresql",
  "architecture": "arm64"
}
```

---

## 6. Previewing a report

**Settings → Administration → Telemetry** shows the payload this instance would
send, right now, rendered from the object the report builder returns.

There is no example payload in the codebase for that screen to display instead.
`buildUsageReport()` is called by the preview and by the transport, and the
preview renders its return value — so a change that added a field would appear
on that screen the moment it shipped, whether or not anybody remembered to
update this document.

The screen also shows the configured endpoint, when a report was last sent, and
a **Send test report** button. That button is the only path that transmits
outside the weekly schedule; it does nothing unless somebody presses it, and it
reports "sent", or "failed" with one of a short fixed list of reasons — the
destination answered with an error, could not be reached, did not answer in
time, or the report was held back by this server's own checks — never a
response body, a hostname or an exception, because an administration page is
not a place to learn what a server's internals look like. "Answered with an
error" is also what a destination where nothing is collecting looks like: the
collector's routes answer 404 until `TELEMETRY_RECEIVER` is on there.

The preview is visible whatever the switches say, including when telemetry is
off. Being able to see what _would_ be sent before deciding is the point.

### If the test report fails

The toast says "The report could not be sent", and a second line says which of
these it was. **Last sent** is the last _success_, so it still reads "never"
after a failure. The failed attempt is stored, but the page does not show it;
the log does.

| The toast says                                                                            | What it means, and what to check                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The destination answered with an error and did not accept the report.                     | The collector replied with something other than success. A **404** means nothing is collecting at that address: the routes answer 404 until `TELEMETRY_RECEIVER` is on there, and a host that serves some other application has no such route at all. A 400 is a payload the collector refused, and a 429 is the collector's rate limit (§12). The page cannot say which — see the log below. |
| This server could not reach the destination.                                              | No answer at all: DNS, a default-deny egress policy that does not allow `balancia.app` (§7), or a TLS failure. A **redirect** also lands here, because a redirect is refused rather than followed (§12).                                                                                                                                                                                      |
| The destination did not answer in time.                                                   | The five-second limit passed. Nothing is retried; press it again.                                                                                                                                                                                                                                                                                                                             |
| The report was held back before sending because it did not pass this server's own checks. | A bug on this side, not the network: the report failed its schema or the content scan that runs after it (§15). Nothing left the server. The log line is **Telemetry payload blocked before sending**, and it names the rule and the path in the payload, never the value.                                                                                                                    |
| No second line                                                                            | The reason is not one an administrator can act on — telemetry was switched off in another tab between the page loading and the press, for instance.                                                                                                                                                                                                                                           |

The reason is also in this server's log, which is where to look first. The line
is **Anonymous usage report could not be sent**, with a `reason` of `rejected`,
`network`, `timeout`, `invalid-payload`, `unsafe-payload` or `too-large`. If you
run the collector yourself, its log has **Telemetry report rejected**, with the
report kind and the exact refusal, which is what tells a 400 from a 429.

Pressing the button repeatedly is itself rate limited, and says so in the toast.

---

## 7. Turning telemetry off

It is off unless somebody asked for it — an administrator moving the switch, or
a deployment setting `TELEMETRY_DEFAULT=true` (§8). Either way:

- **In the UI** — Settings → Administration → Telemetry, and move the switch
  back. Switching usage statistics off also **deletes the local counters**, so
  "off" means the data is gone rather than merely unsent.
- **At the deployment**, which overrides the UI:

  ```bash
  TELEMETRY_MODE=off
  ```

  Restart. Stored opt-ins are ignored, nothing is recorded, no request can be
  made, and the switches are disabled with an explanation rather than silently
  refusing to move.

- **At the network**, if you trust nothing in this repository: Balancia's only
  outbound connections are to `balancia.app` (never, unless opted in), your
  SMTP server, the browser vendors' push services, an exchange-rate provider,
  and a receipt-OCR provider if you configured one — each of them switched on
  by you. A default-deny egress policy leaves the application working, and
  blocking that one host is enough to be certain about what this server sends
  whatever the settings say. The page counter's address,
  `telemetry.balancia.app` (§17), is contacted only by browsers reading the
  project's own site.

---

## 8. Environment configuration

See [Environment reference](environment.md#telemetry) for the full text of each
variable.

```bash
TELEMETRY_MODE=opt-in            # opt-in | local | off
TELEMETRY_CRASH_REPORTS=true     # may an admin enable them
TELEMETRY_DEFAULT=false          # where both switches start
TELEMETRY_DEPLOYMENT=docker-compose  # optional label
TELEMETRY_RECEIVER=false         # run the collector
```

**There is no endpoint setting.** The destination is the constant
`https://balancia.app` in `src/lib/telemetry/endpoint.ts`.
Configuration decides whether anything is sent, never to whom — an address
that could be set from a form or an environment file would be a
request-forgery lever pointed at your own network, and it would make every
statement in this document conditional on nobody having changed it. A fork
edits that line (§14).

**Precedence, in one sentence:** effective = (the mode allows) AND (the switch
is on), where the switch is what an administrator stored, or `TELEMETRY_DEFAULT`
while none has answered.

`TELEMETRY_MODE=local` is the middle setting: counters are recorded on this
server and the preview works, and nothing is ever transmitted. It is what the
development stack uses, and what an operator who wants the numbers for
themselves can use.

`scripts/bootstrap.sh` asks about telemetry on a first run, as one question
with two answers. The first decides whether an administrator may turn it on at
all: yes writes `TELEMETRY_MODE=opt-in`, no writes `off` and takes the choice
away for good. The second decides where the switches start and writes
`TELEMETRY_DEFAULT`. It defaults to no, so pressing Enter through the whole
wizard still produces an instance that records nothing and sends nothing.

It is asked rather than defaulted silently because an operator who is never
told the feature exists has not consented to anything. The question is the
disclosure, and that is exactly what makes a default acceptable here — and
what would make a silent one not.

---

## 9. Retention

**On the sending instance.** Product counters are rows of
`(day, metric, count)` in `telemetry_counters` — no identifiers, nothing
per-event. The maintenance job deletes anything older than **14 days** (a
seven-day window plus slack for a missed run). Switching usage statistics off
deletes all of them immediately.

**On the collector.** An accepted payload is stored in `telemetry_reports` with
the UTC day it arrived and nothing else about the request. A daily job folds
every stored report into `telemetry_daily_stats` — counts of
`(day, kind, field, value)`, e.g. `last7Days.ocrUses` / `6-10` / 412 — and
deletes the raw rows. Anything not folded is deleted after **7 days** anyway.

Aggregates are kept indefinitely. There is nothing in one that belongs to
anybody: they are counts of bucket labels, with no row that could be traced to
a sender, because no report carries anything that identifies one.

This is a description of what the code does. It is not a legal claim about any
particular regulation, and it is not advice about your obligations as an
operator.

---

## 10. Crash reporting

A separate opt-in, off by default, and only meaningful in `opt-in` mode.

What is transmitted is an error class and a component. What is not transmitted
is everything else the exception was holding — and the reason is that error
objects in an application like this are full of exactly what telemetry must
never see. A `DatabaseError` message quotes the failing statement's parameters,
which here are amounts and email addresses. A failed `fetch` quotes the URL. An
assertion quotes both sides of the comparison.

The classifier is allowlist-shaped, in `src/lib/telemetry/crash.ts`. It starts
from nothing and admits a candidate only if it already looks like an
identifier: `/^[A-Za-z][A-Za-z0-9_]{2,63}$/`. Anything else is rejected
**whole** — it is never stripped of punctuation and kept, because
`john@example.com` with the punctuation removed is `johnexamplecom`, which is
still an address. A rejected value becomes `UnknownError`.

Two exceptions are admitted deliberately, both constants rather than data:
PostgreSQL's five-character `SQLSTATE` (`PostgresError_23505`) and Node's own
error codes (`SystemError_ENOSPC`). "The disk filled up" and "the push service
refused the connection" are the two most useful diagnoses a self-hosted
installation produces, and neither is expressible without them.

**Stack traces are not transmitted, at all.** The risk in sending them, even
sanitised, is that a stack frame's arguments and a bundled build's inlined
values are not something a regular expression can be trusted to clean: one
`at handleExpense (…description="Dinner at Chez Marie"…)` is a leak that no
apology fixes. The cost is real — a class name and a component is much less to
debug from than a trace — and it is accepted. The error, with its stack, is
written to this instance's own log where an administrator can read it — less
the values bound to a failed query, which do not belong in a log either
(`src/lib/error-for-log.ts`).

Throttling: at most one report per error class per component per hour, and no
more than 24 per instance per day. An application in a crash loop must not turn
itself into a load generator pointed at the collector.

Note that class names may be less informative in a production build, where a
bundler can rename classes. Balancia's own domain errors set `name` explicitly
and survive it; a third-party class may arrive as `UnknownError`.

---

## 11. Local operational metrics

Separate system, separate code, and never transmitted by Balancia: metrics are
for the person who runs the server, looking at their own server.

`METRICS_ENABLED=true` exposes Prometheus text at `/api/metrics`:

| Metric                                                                                                           | Type      | Labels                                                               |
| ---------------------------------------------------------------------------------------------------------------- | --------- | -------------------------------------------------------------------- |
| `balancia_http_requests_total`                                                                                   | counter   | `route` (template), `method`, `status` (`2xx`/`4xx`/`5xx`)           |
| `balancia_http_request_duration_seconds`                                                                         | histogram | `route`, `method`                                                    |
| `balancia_server_action_total`                                                                                   | counter   | `action`, `outcome` (`ok`/`rejected`/`failed`)                       |
| `balancia_server_action_duration_seconds`                                                                        | histogram | `action`                                                             |
| `balancia_job_total`                                                                                             | counter   | `queue`, `outcome`                                                   |
| `balancia_onboarding_steps_total`                                                                                | counter   | `arrival` (`cold`/`personal`/`shared`), `step` (a screen, or `left`) |
| `balancia_rate_limit_refusals_total`                                                                             | counter   | `bucket`                                                             |
| `balancia_job_duration_seconds`                                                                                  | histogram | `queue`                                                              |
| `balancia_worker_up`                                                                                             | gauge     | —                                                                    |
| `balancia_maintenance_last_success_timestamp_seconds`                                                            | gauge     | —                                                                    |
| `balancia_database_query_duration_seconds`                                                                       | histogram | —                                                                    |
| `balancia_database_pool_connections`                                                                             | gauge     | `state` (`total`/`idle`/`waiting`)                                   |
| `balancia_build_info`                                                                                            | gauge     | `version`                                                            |
| `process_resident_memory_bytes`, `nodejs_heap_used_bytes`, `process_cpu_seconds_total`, `process_uptime_seconds` | gauge     | —                                                                    |

Recurring-expense runs, Splitwise import duration and failures, and
notification delivery are covered by the job metrics: the queue label
distinguishes `recurring.generate`, `import.commit`, `notifications.deliver`
and the rest. A single recurring template that fails does not fail its run —
every other template still generates — so it is not a `failed` job here. It
is logged with its id and its group's, counted as `templatesFailed` in the
run's summary line (logged as a warning when it is not zero), and sent as a
`scheduler` crash report where those are switched on.

A worker that is not running at all produces no job metrics, which is why it
has a gauge of its own: `balancia_worker_up` is 1 while the worker in the web
process is serving its queues and 0 while it is starting, retrying or stopping,
and has no sample where `RUN_WORKER_IN_WEB=false` leaves the jobs to another
container. `balancia_maintenance_last_success_timestamp_seconds` is when the
nightly sweep last finished. The alert to build on them is in
[self-hosting.md](self-hosting.md#alerting-on-the-background-jobs).

The onboarding funnel is `balancia_onboarding_steps_total`. The flow between
arriving and standing on a group is one URL, so page views cannot see it; this
counts each screen as it is reached — `welcome`, `identity`, `profile`,
`arrival`, `checklist` and the rest of `src/components/onboarding/route.ts` —
`signedUp` when a cold arrival's account comes into being (it opens and ends
on `identity`, so no later screen can say it), and `left` when the flow hands
over to a group or the dashboard, split by how the person arrived. Read it alongside `balancia_server_action_total`, where
`auth.startCodeSignup`, `auth.verifySignupCode`, `join.withAccount` and
`join.asGuest` say which of those screens ended in a commit and which in a
refusal. Both labels are literals from the route table; nothing about who was
standing on the screen is recorded.

**Receipt OCR has no server-side duration metric, and cannot have one.**
Recognition runs in the browser against models this instance serves; the server
never sees the image, the text or the time it took. The product counter
`receipt_ocr_used` records that a scan happened and how it ended, and that is
the only thing the server can honestly know.

Two rules keep this endpoint from becoming the leak that telemetry is not:

1. **Every label value is a literal from the source** — a route _template_
   (`/api/groups/[groupId]/export`), a queue name, an outcome. Never
   `request.url`, which carries group and attachment identifiers.
2. **The database histogram has no statement label.** Timing is wrapped around
   the connection pool rather than hooked into Drizzle's logger, because that
   hook is handed the SQL _and its parameters_ — amounts, descriptions,
   addresses. What is recorded is a duration and nothing else.

Protect it: a reverse proxy forwards `/api/metrics` like any other path, so set
`METRICS_TOKEN` unless nothing but your scraper can reach the app. Requests
without a matching `Authorization: Bearer` are refused when the token is set;
with metrics off, the route answers 404.

`scripts/bootstrap.sh` asks about this one too, defaulting to no, and generates
a token when the answer is yes. Because `METRICS_ENABLED` is more often set by
hand afterwards than answered in the wizard, a re-run also checks for the
combination the schema has to allow but rarely means — metrics on, token empty
— and offers to generate one. Declining is a valid answer, and the only one
that is right when the app can be reached only from a private network.

Balancia does not ship an OpenTelemetry exporter. An operator who runs a
collector can scrape this endpoint, or add an exporter in a fork — but nothing
in a default installation talks to an observability backend, and adding an SDK
that could would have made this document's first paragraph harder to say.

---

## 12. Network endpoints

An opted-in instance makes exactly these requests, and no others:

| When                                             | Request                               |
| ------------------------------------------------ | ------------------------------------- |
| Weekly, if usage statistics are on               | `POST https://balancia.app/v1/report` |
| On an error, if crash reports are on, throttled  | `POST https://balancia.app/v1/crash`  |
| When an administrator presses "send test report" | `POST https://balancia.app/v1/report` |

One host, compiled in, no setting that changes it — so this table is the whole
of what an opted-in _server_ can reach, and it stays true without a caveat.
Nor does it have its readers' browsers send anything: page counts, §17, are
taken on the project's own site and on no other instance.

`Content-Type: application/json`. Five-second timeout. **No retries** — a
failed weekly report is simply not sent, and the next one is a week away; a
retry loop across thousands of installations is a way to build an accidental
denial of service against one's own collector. Redirects are refused rather
than followed, so a collector cannot bounce an instance at an address it never
agreed to talk to. No cookies, no credentials, no authorization header, and a
fixed `User-Agent: Balancia` that says nothing the payload does not.

### The receiving side

The collector is this same application with `TELEMETRY_RECEIVER=true`, which is
what makes it inspectable, and what lets a fork run its own without writing a
server. It exposes:

```
POST /v1/report   → /api/telemetry/v1/report
POST /v1/crash    → /api/telemetry/v1/crash
```

- **No authentication.** A report carries no identity by design, so there is no
  account to attach a credential to, and a shared secret compiled into every
  copy of an open-source application is not a credential.
- **8 KiB maximum payload**, checked against `Content-Length` before the body is
  read and against the actual bytes afterwards.
- **Strict schema validation.** Unknown properties are **rejected with 400**,
  not discarded — see §13.
- **Rate limited** to 60 reports per hour per source. The source is read the
  way every other Balancia limit reads a client: from the right of
  `X-Forwarded-For`, counting back
  [`TRUSTED_PROXY_HOPS`](environment.md#trusted_proxy_hops) proxies, never from
  the left, which the sender writes. An IPv6 source counts by its /64.
- **202 Accepted** on success, with no body worth parsing.

---

## 13. Schema versioning and the unknown-property policy

Every payload carries `"schema": 1`.

**Unknown properties are rejected, not ignored.** A field nobody agreed to send
is a bug at one end or the other, and accepting it quietly would turn §3 from a
fact into a claim. The response is `400` with `{"error":"invalid-payload"}`.

**Unknown schema versions are refused clearly**, with `422` and
`{"error":"unknown-schema"}`, rather than as a field-by-field validation
failure — a newer installation talking to an older collector should get an
answer it can be understood from.

Evolving the schema:

- _Adding a field_ is a new schema version. The collector may accept several
  versions at once; the sender always sends one. Old installations keep sending
  the version they know, and are neither broken nor upgraded by the collector.
- _Removing or renaming_ is likewise a version bump.
- The version is checked **before** the body is validated, so version
  negotiation never depends on the shape of a payload the collector may not
  understand.

Old installations therefore keep working indefinitely without change, which
matters more here than usual: a self-hosted instance may go years between
upgrades, and telemetry must never be the reason one starts failing.

---

## 14. Forks: replacing, redirecting or removing telemetry

Balancia is AGPL-3.0-or-later, and this was built to be easy to change.

**Redirect it** — one line, in `src/lib/telemetry/endpoint.ts`:

```ts
export const TELEMETRY_ENDPOINT = "https://telemetry.example.org";
```

Deliberately a constant rather than a setting. A fork is building from source
anyway, so nothing is lost by refusing to make it a runtime option — and what
is gained is that the upstream promises above hold without "…unless somebody
changed it" attached to each one.

**Collect it yourself** — run a Balancia instance with `TELEMETRY_RECEIVER=true`
and point that constant at it. The collector is the same image.

**Disable it for every installation of your fork** — ship
`TELEMETRY_MODE=off`, or change the default in `src/lib/env.ts`. One line, and
`NullTelemetryProvider` is what runs everywhere.

**Replace the transport** — `src/lib/telemetry/providers.ts` holds three
classes behind one interface, and `providerFor()` picks between them. A fork
that wants a different destination, format or cadence writes a fourth and
returns it there. Nothing in `src/modules` knows which provider is running.

**Remove it entirely** — delete `src/lib/telemetry`, the calls to `telemetry.*`
in the domain services (each is one `await` after a commit, never inside a
transaction), `src/modules/telemetry`, the administration page, the two
collector routes and the two queue entries. Nothing else depends on it: no
domain type mentions it, no query joins to it, and every call site is
fire-and-forget.

What is _not_ recommended is quietly changing what is collected while keeping
the copy that says none of it is. The privacy claims in this document and in
the UI are load-bearing.

---

## 15. Privacy and security design decisions

**Typed events, never objects.** The public API is one named function per
event, each taking literal-typed fields:

```ts
telemetry.expenseCreated({
  splitMethod: "percentage",
  direction: "out",
  multiCurrency: true,
  hasReceipt: false,
  participantCount: 4,
});
```

There is deliberately no `track(name, payload)`. `telemetry.expenseCreated(expense)`
does not compile, because an `Expense` is not assignable to any parameter — so
the mistake that leaks financial data is a type error at the call site rather
than a review comment somebody has to remember to write.

**The pipeline is one-way, with checks at each hand-off:**

```
domain event → explicit mapper → counter keys → local aggregation
             → report builder → schema validation → content guard → transport
```

**A content guard that does not know the schema.** Before anything is sent,
`src/lib/telemetry/guard.ts` walks the payload and refuses it if any key or
string looks like an address, a URL, a credential, a UUID, a long number, a
path, or simply anything longer than 64 characters. The schema is what a future
change edits; this is what that change still has to get past. A trip drops the
payload and logs the rule — never the value.

**Buckets everywhere, coarser where it matters.** Activity counts use a
ten-step ladder; installation _sizes_ use a shorter one that ends at `100+`,
because a user count barely moves and would otherwise be near-stable
identifying material in every weekly report.

**Aggregate, don't stream.** Events become numbers locally. One request a week
leaves the instance. Nothing is sent per action, which means the collector
cannot see the shape of a day's activity even in aggregate — and an instance
that is switched off for six days sends the same report as one that was busy on
Tuesday.

**Bounded traffic.** No retries. One weekly report, enforced by a six-day floor
so a retried job or a second scheduler cannot double it. Crash reports throttled
per class and per day.

**No endpoint in the UI.** Deliberate, and worth being explicit about: a
configurable endpoint in an administration form is server-side request forgery
with extra steps. The setting lives where only the operator can reach it.

**Known limitations, stated rather than glossed:**

- _Fingerprinting._ A report carries no identifier, but the combination of
  version, architecture, deployment kind, feature flags and size buckets is not
  unique-free in principle — an unusual combination could be rare. The
  mitigations are that everything is bucketed, that sizes are bucketed coarsely,
  that the cadence is weekly, and that nothing durable ties two reports
  together. It is a real residual risk and it is the reason §16 exists.
- _IP addresses at the network layer._ See §16.
- _`AUTH_SECRET` and the collector's rate limiter._ See §16.

---

## 16. No installation identifier, and what that costs

There is no `installation_id`, `instance_id`, `machine_id`, hostname, domain or
URL in any payload, and no column for one in either the sender's or the
collector's schema. Two reports from the same instance are indistinguishable
from two reports from different instances.

**This was chosen knowing what it costs.** Without a stable identifier the
project cannot measure retention, cannot say how many distinct installations
exist, cannot separate "one busy instance" from "ten quiet ones", and cannot
tell an upgrade from a new install. Those are genuinely useful things to know,
and they are given up on purpose: an identifier that persists across reports is
the difference between statistics and a record of a particular server, and
every system that has one eventually finds a reason to join something to it.

If a future version needs installation-level analytics, that is a change to
this document and to the consent copy first, and to the code second.

### IP addresses

**On the wire, unavoidably.** An HTTP request has a source address. The
collector does not read it, does not log it and does not store it as analytics
data — but it exists in transit, and pretending otherwise would be the kind of
claim this document is written to avoid.

**In access logs, which is infrastructure, not application.** Balancia's own
logs (pino) never record a client address for these routes. If a reverse proxy,
CDN or platform sits in front of a collector, _that_ will write access logs
containing source addresses unless configured not to. Anyone operating a
collector should disable access logging for the telemetry paths. For nginx:

```nginx
location /v1/ {
    access_log off;
    proxy_pass http://balancia:3000/api/telemetry/v1/;
}
```

Caddy:

```
handle /v1/* {
    log_skip
    reverse_proxy balancia:3000
}
```

The self-hosted side has nothing to configure: a sending instance makes an
outbound request and receives nothing to log.

**In the collector's rate limiter, pseudonymously and briefly.** Refusing a
flood requires distinguishing one source from another. What is stored is an
HMAC of the address (an IPv6 source's /64) under the collector's own
`AUTH_SECRET`, salted with the
UTC day, in the `rate_limits` table, swept within 24 hours by the maintenance
job — never joined to a report, and never seen by the analytics tables.

That is a pseudonym, not anonymity: somebody holding both a database dump and
`AUTH_SECRET` could confirm a _guessed_ address by recomputing the hash, and
could enumerate IPv4 space to recover one. The alternatives were a single global
limit — which would let one abuser deny service to everyone — or no limit at
all. The trade is stated here rather than smoothed over.

---

## 17. Page counts on the public pages

**A self-hosted instance does none of this, whatever its telemetry switch
says.** This section describes `https://balancia.app`, the project's own site.
It counts views of its public pages with [Umami](https://umami.is), at
`telemetry.balancia.app`: which were opened, where the reader came from, which
of the page's own buttons they pressed, and how long the page took to draw. The
public pages are the ones a stranger reads before there is an account — the
homepage, the comparison pages and the sign-in and registration screens.

### Only on the project's own site

Two things have to be true before a page renders the counter:

| Instance                            | Telemetry   | Weekly report | Public-page counts |
| ----------------------------------- | ----------- | ------------- | ------------------ |
| Any other `APP_URL`                 | switched on | yes           | **never**          |
| `APP_URL` is `https://balancia.app` | off         | no            | no                 |
| `APP_URL` is `https://balancia.app` | `local`     | no            | no                 |
| `APP_URL` is `https://balancia.app` | switched on | yes           | yes                |

Everywhere else no script tag is rendered, no request is made, and the
Content-Security-Policy does not admit the collector, so a page that tried
would be stopped by the browser. `OFFICIAL_ORIGIN` in `src/lib/public-pages.ts`
is the address compared against, and `umamiDestination` in
`src/lib/analytics/umami.ts` is the comparison.

**Up to and including 3.2.1 this was not so.** One switch turned on both the
weekly report and these counts, on every instance. The switch is described as
one report a week, and the screen it is on lists this instance's address under
"Never collected" — but a page view names the host it was on, and it is the
visitor's browser that sends it, so the collector also sees that visitor's IP
address. An administrator who had read only the screen had agreed to something
else, and on behalf of visitors nobody asked. An instance with telemetry on
stops sending page counts when it is upgraded; there is nothing to switch off.

### Where the counts go

`https://telemetry.balancia.app/script.js`, compiled into
`src/lib/analytics/umami.ts`. Not a setting, for the reason the report's
endpoint is not one (§8): an address that can be set is a lever, and it would
make every statement here conditional on nobody having changed it.

It is not the host the weekly report goes to, and cannot be: Umami answers at
`telemetry.balancia.app`, and the report's collector is the application itself,
at `balancia.app`.

The website ID sits on the next line — `022fe040-…`, which is not a secret:
Umami puts it in a `data-website-id` attribute, so it is in the page source of
every page that loads the tracker. It identifies a dashboard, not a visitor. A
fork replaces both lines, or deletes the ID, which leaves a build that renders
no tag and widens no policy.

### Where the tracker runs

| Page                                                  | Counted              |
| ----------------------------------------------------- | -------------------- |
| `/` and `/fr`                                         | when telemetry is on |
| `/splitwise-alternative`, `/fr/alternative-splitwise` | when telemetry is on |
| `/tricount-alternative`, `/fr/alternative-tricount`   | when telemetry is on |
| `/sign-in`                                            | when telemetry is on |
| `/register`, `/register/password`, `/register/done`   | when telemetry is on |
| `/forgot-password`, `/reset-password`                 | when telemetry is on |
| Everything else                                       | **never**            |

The first three rows are the pages listed in `src/lib/public-pages.ts`, in each
language; [seo.md](seo.md) describes them. The rest are `COUNTED_SCREENS` in
`src/lib/analytics/bridge.ts`. Together they are `COUNTED_PATHS`, a list of
exact addresses, and that list — not this table — is what the code enforces.

The boundary is not a setting either. Balancia's URLs name groups and expenses
— `/groups/{groupId}/expenses/{expenseId}` — and a page view carries the URL.
There is no configuration of Umami, or of any analytics product, that makes
that safe to send anywhere.

It is held in two places, because the first turned out not to be enough.

**Where the tracker is loaded.** Only the layouts of the pages above render
it, and `src/components/analytics/umami-script.test.tsx` fails the build if
the component is imported anywhere else — or if the public pages' shell is
wrapped around anything but a public page. This decides who loads a
third-party script at all.

**What a loaded tracker may say.** Every message passes a hook on its way out
(`data-before-send`), and the hook sends nothing whose address is not on the
list, whatever kind of message it is. A referrer from within the site is held
to the same list.

The second exists because of what the first missed. The tracker hooks the
browser's history when it loads and counts every navigation after that, and
signing in is a navigation rather than a page load — so a tracker loaded on
`/sign-in` went into the application with the reader and reported each screen
they opened until their next full reload. **From the day page counts shipped
until this was fixed, an opted-in instance sent the paths of signed-in
screens, group and expense identifiers included, for any reader who had
signed in from a counted page.** On the project's own instance that was 96
distinct such addresses over two months, found by reading the collector's
page list. No amount, name or description was in them — a path is an
identifier, not a record — but it is precisely what this section said was
never sent, and the section was wrong.

Three things were changed so that it cannot be wrong in the same way again.
The hook decides by address at the moment of sending, so where the tag
happens to be is no longer the boundary. The tracker's tag is not in the
page's HTML: the script that defines the hook is the script that loads the
tracker, so the tracker cannot arrive without it. And the hook fails closed —
an address it cannot read is an address it does not send.
`src/lib/analytics/bridge.test.ts` runs the shipped script, as shipped,
against the addresses of signed-in screens and asserts that nothing is sent
from any of them.

Four attributes on the tag are load-bearing rather than decorative:

- **`data-exclude-search`** — two of the public pages carry a group ID in the
  query string: `/sign-in?next=/groups/{id}`, written by
  `groups/[groupId]/layout.tsx` when a signed-out reader opens a group link,
  and `/register/done?group={id}` after registration. Without this the tracker
  would report the whole query.
- **`data-before-send`** — the hook described above. It is also the one way
  anything from the query gets back through the door the previous attribute
  closes, and the next section is about that.
- **`data-do-not-track`** — honours the browser's signal, at the cost of
  accuracy on a number nothing depends on.
- **`data-performance`** — sends how long the page took to draw, as the browser
  measured it: time to first byte, first and largest contentful paint, layout
  shift and interaction delay. Five numbers and no content. A public page that
  is slow is one a search engine ranks lower, and the reader's own browser is
  the only place the real figure exists.

### Campaign labels: the one part of the query that is sent

The query string is dropped whole, and has to be. It is also where a link says
which link it is — `?utm_source=newsletter` — and an assistant that cites
Balancia in an answer adds exactly that to the link it shows. For somebody
reading the answer in an app there is no referrer, so that label is often the
only trace the answer leaves.

So the tracker is told the label and nothing else from the query. A hook beside
the tag (`src/lib/analytics/bridge.ts`) starts from the address with its query
already removed and puts back a parameter only if all of these hold:

- its **name** is one of `utm_source`, `utm_medium`, `utm_campaign`,
  `utm_content`, `utm_term` or `ref` — a list of names that mean "which link",
  with `next` and `group`, the two that carry an identifier, not on it;
- its **value**, lower-cased, is a label: at most 64 characters of `a–z`,
  `0–9`, `.`, `_` and `-`;
- and the value contains nothing shaped like the start of a UUID, which is what
  every Balancia identifier is.

A value that fails is dropped whole, never cleaned up and kept — the reasoning
in §10, where it is said of error messages. If the hook fails to load, or
throws, nothing from the query is sent at all: `data-exclude-search` is still
on the tag, and the hook can only add to what that left.

### Which buttons are counted

A page view says a page was opened. It does not say whether the reader went on
to create an account or left for the repository, and that is the one thing the
public pages exist to find out. So a click on one of the page's own buttons is
counted, by name:

| Event                 | Sent with                                     | When                                         |
| --------------------- | --------------------------------------------- | -------------------------------------------- |
| `signup`              | `at` — where on the page                      | "Create your account" is pressed             |
| `sign-in`             | `at`                                          | "Sign in" is pressed                         |
| `demo`                | `at`                                          | "Try the demo" is pressed                    |
| `source`              | `at`                                          | A link to the repository is followed         |
| `self-hosting-guide`  | `at`                                          | The self-hosting guide is opened             |
| `install-copied`      | —                                             | The install commands are copied              |
| `faq`                 | `question` — its key, e.g. `selfHost`         | A question on the homepage is opened         |
| `language`            | `to` — a language code                        | Another language is chosen from the menu     |
| `comparison`          | `with` — `splitwise` or `tricount` — and `at` | A link to a comparison page is followed      |
| `signup-completed`    | —                                             | A cold arrival at `/register` has an account |
| `guest-group-started` | —                                             | The same arrival started a group as a guest  |

`at` is one of `header`, `hero`, `comparison`, `self-hosting`, `closing` or
`footer`. That is the complete list, and every value in it is a literal in the
source: `src/lib/analytics/events.ts` types an event the way §15 describes for
the weekly report, so there is no `track(name, payload)` to hand a string to.
Nothing a reader typed and nothing the database holds can be put in one.

The last two are not clicks. The sign-up flow is one address from its first
screen to its last, so no page view can say that it ended in an account; the
flow says so itself, once, at the screen after the credential
(`src/components/onboarding/funnel.ts`). Only for somebody who arrived with no
invitation: every other arrival's address is a token, the tracker is not on
those pages, and the hook would drop anything sent from one.

An element is counted only if the source marked it. The script reads the
`data-track` attributes of the element pressed and nothing else about it — not
its text, not where it links to. It never holds a click back to wait for the
collector, so a button goes where it goes whether or not the count arrives.

The inline script carries the request nonce, because `'strict-dynamic'` in the
CSP means host allowlists in `script-src` are ignored entirely; the tracker it
goes on to load is trusted for having been created by it. The only directive
that changes is `connect-src`, and the host it gains is derived from the script
URL rather than stated separately, so the address the tracker posts to and the
address the policy admits cannot disagree. On the project's own site that
directive is present whether or not telemetry is on — a permission is not a
request, and `proxy.ts` runs on every request and must not read the
database to decide a header.

### What this costs, said plainly

These counts are **not** covered by the guarantees in §16. The weekly report
has no identifier of any kind; Umami derives a visitor ID by hashing the IP
address together with the user agent and a rotating salt. No cookie is set and
no IP is stored, but that hash is a pseudonym lasting about a day.

It is a defensible trade for the project to make about its own site, on pages
that contain no expenses, no groups and no accounts. It is not one to make for
the visitors of somebody else's, which is why the counter is not there.

The landing page says which of the two states it is in, in its own copy, rather
than leaving a reader to check the network tab.

---

## Where the code lives

| Path                             | What it is                                                |
| -------------------------------- | --------------------------------------------------------- |
| `src/lib/telemetry/events.ts`    | The complete event vocabulary, as literal types           |
| `src/lib/telemetry/index.ts`     | The typed API the domain calls                            |
| `src/lib/telemetry/buckets.ts`   | The bucket ladders                                        |
| `src/lib/telemetry/schema.ts`    | The wire contract, shared by sender and collector         |
| `src/lib/telemetry/guard.ts`     | The content scan that does not know the schema            |
| `src/lib/telemetry/providers.ts` | Null / Local / Balancia                                   |
| `src/lib/telemetry/report.ts`    | The one serializer, used by the preview and the transport |
| `src/lib/telemetry/crash.ts`     | Error → class name                                        |
| `src/lib/telemetry/transport.ts` | The outbound request                                      |
| `src/lib/telemetry/receiver.ts`  | The collecting side                                       |
| `src/lib/telemetry/settings.ts`  | Deployment ceiling × administrator switch                 |
| `src/lib/metrics/`               | Local Prometheus metrics — unrelated to the above         |
| `src/lib/analytics/umami.ts`     | Public-page counts, on the project's own site (§17)       |
| `src/lib/analytics/bridge.ts`    | The campaign-label allowlist and the click counter (§17)  |
| `src/lib/analytics/events.ts`    | The buttons that are counted, as literal types (§17)      |
| `src/app/settings/admin/`        | The administration screen                                 |
