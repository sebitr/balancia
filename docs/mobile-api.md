# The mobile API

The web app never needed HTTP endpoints for the core domain — Server
Components read the services directly and Server Actions write through them.
A native client can do neither: the RSC protocol's action IDs change on every
build. So `src/app/api/mobile.ts` and a set of thin route handlers expose the
same service calls over plain JSON, for the iOS app in `ios/` and anything
else that speaks HTTP.

Nothing here adds business logic. Every handler is the same three steps as a
Server Action — validate with the shared zod schema, resolve an authorized
actor, call the domain service — and the schemas _are_ the contract:
`expenseInputSchema` and `settlementInputSchema` from
`src/modules/expenses/schemas.ts` validate the write bodies verbatim, so the
two clients cannot drift apart on what an expense is.

## Conventions

Same rules as everywhere else in Balancia, restated because a client author
lands here first:

- **Money is a decimal string of integer minor units** (`"6390"` for €63.90),
  never a JSON number. Currency exponents vary (JPY 0, KWD 3) — see
  `src/modules/currencies/iso-4217.ts`. The largest amount is 10¹⁸ minor
  units, either sign; a larger total, an exact split part larger than that
  (a credit may be negative, not bigger), or a conversion that lands past it
  is a 422.
- **Exchange rates are decimal strings**, `1 source = rate target`, plain and
  positive. A rate above 1,000,000,000 to one is a 422, and so is one with
  more than twelve decimal places wherever it is applied.
- **Calendar dates are `YYYY-MM-DD` strings** with no timezone; instants are
  ISO 8601. A date is a day the calendar has, between `1900-01-01` and
  `2999-12-31`: `2025-02-30` on a write is a 422 saying so, and on
  `/api/rates?on` a 400. The inbox's `before` instant is held to the same
  years.
- **Refusing an outsider is 404**, indistinguishable from a group that does
  not exist (same rule as the export route). A path id that is not a UUID is
  the same 404, answered before any lookup. Missing authentication is 401.
  Refusals a person should read (a bad split, a rate limit) are 422 / 429 with
  `{"error": "..."}`. An edit refused because somebody else changed the entry
  first is 409 with `code: "editConflict"` — see _Editing without overwriting
  somebody else_.
- Text holding a NUL character, which the database cannot store, is 400 with
  `code: "unsavableText"` on any field.
- Every response is `Cache-Control: private, no-store`.
- **Refusing somebody in the group is not a 404.** It says what stopped them,
  with a `code` beside the sentence — see
  [Refused inside a group](#refused-inside-a-group).
- **The sentence is English**, except where a section below says a client
  should show it: joining by a link, and everything from
  [Known people](#known-people) to [Cloud backup](#cloud-backup), answer in the
  reader's language (the locale cookie, then `Accept-Language`).

### Refused inside a group

Somebody already in the group is told what stopped them, because "Not found."
about their own group reads as the group having gone. The status says which
kind of refusal it is, and the body carries a stable `code` beside the English
sentence. Branch on the code, not on the prose:

```json
{
  "error": "You own this group, so you cannot leave it. Archive it or delete it instead.",
  "code": "ownerCannotLeave"
}
```

| Status | `code`                  | When                                                                                                                                                                                                  |
| ------ | ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 422    | `participantNotInGroup` | An expense, repayment or recurring template names somebody removed from the group, or never in it                                                                                                     |
| 409    | `groupArchived`         | A write to an archived group. Restoring it is the group's own PATCH, which is not refused                                                                                                             |
| 409    | `ownerCannotLeave`      | `DELETE …/participants/:id` by the group's owner on their own row — see [Leaving a group](#leaving-a-group)                                                                                           |
| 409    | `ownerNotRemovable`     | `DELETE …/participants/:id` on the group's owner by somebody else. A group has one owner, and only the owner may remove people, so in practice it is `ownerCannotLeave` that a client meets           |
| 409    | `participantHasAccount` | `POST …/participants/:id/invitation` for somebody who signs in with their own account                                                                                                                 |
| 403    | `noPermission`          | An owner-only action asked for by a member or a guest: removing or restoring anybody else, invitations and the join link, the group's settings, deleting it. Also a guest asking to leave — see below |
| 403    | `notYourAccount`        | `PATCH …/participants/:id` on somebody else who has an account — only they change their own name and email                                                                                            |
| 403    | `notYourComment`        | Changing a comment somebody else wrote, deleting one without being its author or the group's owner, or restoring one somebody else deleted                                                            |
| 409    | `tooManyComments`       | A comment on an entry that has 500 of them                                                                                                                                                            |
| 409    | `merge…`                | Two places that cannot be merged, or a merge no longer waiting or no longer to be undone — see [Merging two places](#merging-two-places)                                                              |

Each is given only after the caller has been let into the group, so none of
them tells an outsider anything: that the group exists, and what the caller's
role allows, are already in every group read. **A 404 with no `code` is the one
answer that means the group is out of reach** — gone, or not the caller's —
or that the item named in the path is not in it. On anything else, keep the
group: show the sentence, and let the person change what they asked for.

The table is `IN_GROUP_STATUS` in `src/app/api/mobile.ts`. A refusal nobody has
placed in it falls to the 404, and `src/app/api/mobile.test.ts` fails the build
until every refusal the services can throw has been placed or deliberately
left there.

Three routes answer their own refusals and have not moved: the receipt upload
and the receipt scan still say 404 to a write on an archived group, and the
export says 404 to a guest.

## Sessions

Cookie-based, exactly like the browser: `POST /api/auth/session` runs the same
rate limits and `signInWithPassword` as the sign-in action and sets the
`balancia_session` cookie; URLSession-style clients store and return it on
their own. That is the way in for a client acting _as the person_ — a native
app, a browser, anything with a screen to type a password into.

Software that is not a person holding a phone should not hold a session cookie
at all. A Shortcut, a cron script, a wall tablet and an MCP server each want
something narrower and revocable, and that is [an API key](#api-keys) below: a
bearer credential the account mints for itself, scoped to reading or writing,
optionally pinned to one group, and refused outright on the account and the
door. The two schemes never mix on one request — see _Which credential
answered_ below.

| Method | Path                | Notes                                                                                                                                                                                                         |
| ------ | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/auth/session` | `{email, password}` → `{user}`, sets cookie. 401 on bad credentials, 429 under `signIn`, keyed by client, or `signInEmail`, keyed by the address typed (20 an hour).                                          |
| POST   | `/api/auth/session` | `{email, code}` — the six digits `POST /api/auth/code` mailed — → `{user}`, sets cookie. 401 on a wrong or expired code, 429 under `verifyCode`, keyed by address.                                            |
| POST   | `/api/auth/session` | `{appCode, verifier}` — the end of [signing in through the browser](#signing-in-through-the-browser) — → `{user}`, sets cookie. 401 on a code that is spent, lapsed or not this client's, 429 under `signIn`. |
| POST   | `/api/auth/code`    | `{email}` → `{ok: true}`, always, whether or not the address has an account. Mails a sign-in code under the `signInCode` bucket; 422 on an instance without SMTP.                                             |
| GET    | `/api/auth/options` | Anonymous: `{password, code, passkey, apple, browser}` — which ways in this instance offers, so a client hides a button before offering one that cannot work.                                                 |
| GET    | `/api/auth/session` | Who am I: `{user, guest}` — `guest` names the one group a guest cookie is pinned to; `user.accentColor` is an accent _name_ (see `docs/appearance.md`). 401 signed out, with `code: "signedOut"`.             |
| DELETE | `/api/auth/session` | Revokes the session and clears the cookie. An optional `{pushEndpoint}` body also forgets that push subscription. Answers `Clear-Site-Data: "cache"`, which a browser acts on and a native client can ignore. |

Send `Accept-Language` with the language your app is showing when you sign
somebody in or up. The account keeps it, and a push or an email to somebody who
never chose a language is written in it
([notifications.md](notifications.md#whose-language)).

Guests are not signed in here: the `/join/[token]` and `/join/g/[token]`
routes are already plain HTTP and set the guest cookie themselves — see
_Invitation links_ below for how a native client redeems one.

### Signing in with a mailed code

An account created with a code or a passkey on another device has no password,
and "Incorrect email or password" is the sentence it used to get from a native
client. `POST /api/auth/code` is the web's "Email me a sign-in code" over JSON:
it mails six digits to the address if there is an account behind it, and
answers `{ok: true}` either way — which addresses are registered is not this
route's to say. The code is then the proof on `POST /api/auth/session`, in place
of the password:

```json
{ "email": "…", "code": "482 913" }
```

Spaces and anything else that is not a digit are dropped before the code is
checked, so what iOS offers from the keyboard works as typed. A code lives ten
minutes and works once; a wrong guess does not spend it, but the address's
`verifyCode` bucket bounds how many may be tried. Asking for another code
retires the one before it, so a client should wait on the first mail rather
than tap twice — the web's button counts down thirty seconds for exactly that
reason.

A code is also proof of the address. On an account whose address had never
been proved — a passkey signup made somewhere else, say — the first code spent
removes every passkey, Apple link, API key and session the account held until
then, and drops any password, so the session it opens is the only way in left
standing. A client should not be surprised when a passkey it had stored for
that account stops being recognised afterwards: `passkeyUnknown` is the signal
to stop offering it.

One inbox is sent at most three codes an hour, whoever asks. Past that the
route still answers `{ok: true}` but mails nothing and retires nothing, so the
last code sent stays the one that works; a client cannot tell the difference,
and that is the point. The code is mailed after the answer has gone, so
`{ok: true}` takes the same time for an address with an account as without,
and a mail server that fails is a line in the instance's log rather than an
error on the screen.

`GET /api/auth/options` says whether the instance can do this at all — `code`
is false without SMTP, and on the public demo — and, beside it, whether Sign in
with Apple is configured. The web's page knows these when it renders and hides
the buttons that cannot work; a native client reads them here before laying out
its screen, because the instance it is pointed at may be anybody's.

### Signing in through the browser

An app may ask for a saved password or a passkey only for the domains written
into it when it was signed. The published iPhone app names `balancia.app`; it
cannot name an instance it has never heard of, so on a self-hosted one a
password manager finds nothing for the app's own form and a passkey is refused.
The instance's own sign-in page has neither problem. `browser: true` in
`GET /api/auth/options` says the server can hand the result to the app; a server
older than this does not send the field, which reads as no.

1. Make a random `verifier` (43 to 128 unreserved characters) and a random
   `state` (16 to 128 of `A–Z a–z 0–9 _ -`), and keep both.
2. Open `/sign-in/app?challenge=<S256 of the verifier>&state=<state>` in
   `ASWebAuthenticationSession`, waiting on the `balancia` scheme. The person
   signs in there however they like and is asked whether to sign the app in.
3. The browser is sent to `balancia://signed-in?state=…` with a `code`, or with
   `error=denied` if they said no. Drop an answer whose `state` is not yours.
4. `POST /api/auth/session` with `{"appCode": "…", "verifier": "…"}`.

The code lives two minutes, is spent by the first attempt whether or not that
attempt was right, and stops working if the browser session that approved it
ends. The session the app gets is its own: signing out of the browser leaves
it standing. `/sign-in/app` is a page rather than an API, and it asks every
time, because another app on the phone could open it too.

Password, passkey, mailed code and Sign in with Apple all come back to that
page. Registering does not: it ends on the dashboard, and signing in is started
again from the app.

### Registering

`POST /api/auth/register` is `registerUser` over JSON — `{name, email,
password}` → 201 `{user, verificationRequired}` under the `signUp` rate
bucket. With SMTP configured the instance mails a confirmation and issues no
session; without it the session cookie is set right away, like the web form.
The confirmation link signs in only a browser holding the registration cookie
this call sets, which a link opened from the mail app normally is not — so it
opens a web page that asks for the password, confirms the address and signs in
there. The client then signs in with the password it already has.
Registration refusals (email taken, registration closed, password policy) are
422, not the 401 a failed sign-in maps to.

### Creating an account may cost a second of work

An instance may set
[`SIGNUP_PROOF_OF_WORK`](environment.md#signup_proof_of_work), and then every
door to account creation — this route, `POST /api/auth/passkey/signup`, and the
web's own forms — refuses a signup that does not carry a solved challenge.

`GET /api/auth/challenge` is how a client finds out, and it answers on an
instance that wants nothing as readily as on one that does:

```json
{ "enabled": false }
```

```json
{
  "enabled": true,
  "algorithm": "SHA-256",
  "nonce": "b9Vd…",
  "challenge": "3f7c…",
  "maxNumber": 150000
}
```

`challenge` is the hex SHA-256 of `nonce` followed by a number the server drew
below `maxNumber`. Count from zero until the hashes match — there is no
shortcut, which is the point — and send the number back on the signup:

```json
{
  "name": "…",
  "email": "…",
  "password": "…",
  "proofOfWork": { "nonce": "b9Vd…", "number": 91422 }
}
```

A challenge is good for fifteen minutes and for exactly one signup: the answer
is spent whether or not the account was created, so a signup refused for some
other reason needs a fresh challenge before the retry. A missing or spent
answer on an instance that wants one is a 422 from `/register` and a 400 from
the passkey route.

Ask for the challenge when the signup screen opens rather than when the button
is pressed. On a phone the search takes about a second, and it should happen
while somebody is still typing.

A client that never implements any of this keeps working everywhere the setting
is off, which is the default.

## Reads

| Method | Path                                                                  | Body of the answer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------ | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/groups`                                                         | The home screen: `loadHomeOverview` serialized — buckets (`needsYou`, `youAreOwed`, `settled`, `archived`), net position, per-currency totals. Users only; guests get 403 and read their one group directly. An archived position has no figures: `amounts` empty, `net` and `owedTo` null.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET    | `/api/groups/:groupId`                                                | One group as its screen opens: the access (`group`, `role`, `participantId`, `permissions`), active participants, and `loadGroupOverview` (positions, per-currency overviews, balance rows, suggested repayments, spending periods). Also `liveMark` — see [Hearing of changes](#hearing-of-changes).                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET    | `/api/groups/:groupId/expenses?limit&offset`                          | `listExpenses`, newest first, payers and shares resolved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/api/groups/:groupId/expenses/:expenseId`                            | One expense **with `splitInput`**, so an edit form reopens at what was typed, and its `version` — also sent as the `ETag` — for the edit to hand back as `If-Match`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/api/groups/:groupId/settlements?limit`                              | `listSettlements`, newest first.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/groups/:groupId/settlements/:settlementId`                      | One settlement **with `paymentMethod`** (the list omits it on purpose — see `getSettlement`) and its `version`, also sent as the `ETag`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| GET    | `/api/groups/:groupId/expenses/:expenseId/attachments`                | The receipts on one expense (`id`, `fileName`, `contentType`, `byteSize`); bytes come from the per-attachment download route.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET    | `/api/groups/:groupId/participants`                                   | The People screen's rows: `listParticipants` with the invitation state (`hasActiveInvitation`, created/expires/last-used instants) of a personal link. A seat waiting for an account picked from "From your groups" reads `hasActiveInvitation: false`. Also inlined in the group read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/groups/:groupId/expenses/:expenseId/comments`                   | `{comments, writable}`: what the group said about one entry, oldest first — see [Comments](#comments). Session only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/api/groups/:groupId/known-people`                                   | `{people}`: accounts the reader shares another group with, for the add sheet — see [Known people](#known-people).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/known-people`                                                   | The same for a group not made yet.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| GET    | `/api/groups/:groupId/merge?place&with`                               | `{preview}`: what merging two places would move — see [Merging two places](#merging-two-places).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `/api/merges`                                                         | `{merges}`: the merges waiting for the reader's answer.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/groups/:groupId/versions`                                       | The days kept of the group — see [Earlier versions](#earlier-versions).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/groups/:groupId/versions/:versionId`                            | `{version}`: one kept day, with its balances and entries.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/api/groups/:groupId/versions/:versionId/copy`                       | `{preview}`: what a new group made from it would hold.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| GET    | `/api/deleted-groups`, `…/:id`, `…/:id/versions/:versionId`, `…/copy` | The same for the groups the account deleted, for thirty days.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET    | `/api/assistants`                                                     | `{enabled, address, connections}` — see [Password, receipts and assistants](#password-receipts-and-assistants).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/api/backup`                                                         | Everything the backup screens draw — see [Cloud backup](#cloud-backup).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| GET    | `/api/groups/:groupId/activity?limit&via`                             | `listGroupActivity` as written, newest first (default 100, max 200). Each event carries `actorParticipantId`, the actor's own row in the group (null for the system); a removal whose actor is the person removed is somebody leaving. See [Reading the activity log](#reading-the-activity-log).                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/groups/:groupId/recurring`                                      | `listRecurringExpenses`: templates with their schedule, `nextRunAt`, `pausedAt`, `generatedCount`, and `stoppedBy`: the names of those in it who have left the group. While there is anybody, its dates are skipped until an edit takes them out.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/groups/:groupId/recurring/:templateId`                          | `{template}`: one template **whole** — payers, `splitMethod`, `splitEntries`, `weekOfMonth`, `count`, rate, notes — in the shape `PUT` takes back, plus `editFrom` and `editEarliest`, the days an edit starts from and may start from. See [Changing a recurring expense](#changing-a-recurring-expense).                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `/api/groups/:groupId/reminders`                                      | `listRemindRecipients`: who owes the reader, per-currency debts, the channel, the 24-hour lock, `payWith` (the reader's own ways to be paid this debt, `{method, kind, text, code}`, as ranked) and `link`: `{kind: "group"}`, or `{kind: "invite", url}` for an owner, never a key. See `docs/settling-up.md`.                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| GET    | `/api/groups/:groupId/categories`                                     | The picker's suggestion data: `loadFrequentCategories` + `loadMappings` (group's own plus the reader's learned merchants).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| POST   | `/api/groups/:groupId/categorize`                                     | What a description is about: `classifyTransactionSync` against this group's learned mappings. Body `{description, note?, recurring?}`; answers `{classification}` or `{classification: null}` with nothing to go on.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/api/groups/:groupId/join-link`                                      | The newest group-wide link — `{status, url, prefix, createdAt, expiresAt, lastUsedAt}` — or `{link: null}`. Owner only, like the card it draws, and the guest who started a group nobody owns yet. `url` is null for a link minted before the token gained a sealed copy, or under a since-rotated `AUTH_SECRET`: it still works for everyone holding it, but cannot be shown again.                                                                                                                                                                                                                                                                                                                                                                      |
| GET    | `/api/groups/:groupId/transactions?cursor&limit&…`                    | One page of the group's history, expenses and repayments in one list, newest first (40 by default, 500 at most). Feed `cursor` back for the next page; a null cursor is the end. Optionally filtered and reordered, and with `count` a count instead of a page — see below the table.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| GET    | `/api/groups/:groupId/stats`                                          | `loadGroupStats`: all three windows, every currency and the all-time records in one read.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| GET    | `/api/groups/:groupId/participants/:participantId/stats`              | `loadMemberStats` for one member, removed people included.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `/api/groups/:groupId/settle-up`                                      | `loadSettleUp`: the shortest set of transfers that clears the group, split into the reader's own and everybody else's, plus `payoutHints` — never for an API key.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| GET    | `/api/profile`                                                        | `{profile, latestEntry}`: the account's name, address and display preferences, `sharesLiveEntries` among them, and the entry the money preview is drawn from. Session only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| GET    | `/api/notifications?limit&before&include`                             | The inbox plus `unread`. Users only. A request to take a seat (`invitation.received`) and its answer (`invitation.declined`) are left out of both, so an app that does not know those kinds cannot choke on them: the requests themselves are `GET /api/seat-requests` — see [Requests to take a seat](#requests-to-take-a-seat). So are the two requests to merge two places (`merge.requested`, `merge.confirm_requested`), which have no endpoint here yet: they are answered on the web, and `recurring.stopped`, which `stoppedBy` on the template says as well. And so, unless the client asks with `include=comments`, are the three kinds about comments (`comment.created`, `comment.mentioned`, `comment.replied`) — see [Comments](#comments). |
| GET    | `/api/notifications/preferences`                                      | The six category switches, `email` where the server can send one, and `mutedGroupIds`. See [Email about what waits](#email-about-what-waits).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| GET    | `/api/seat-requests`                                                  | `{requests: [{id, groupName, seatName, inviterName, inviterHue, createdAt}]}`: the requests to take a seat waiting for the signed-in account, newest first. No money, no group id, no account id. Session only — see [Requests to take a seat](#requests-to-take-a-seat).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

Every settlement, in the list, on its own and in `/api/groups/:groupId/export`,
carries `betweenOwnPlaces`. It is `true` only for a repayment made between two
places in one group that were later merged into one
([design/people-across-groups.md](design/people-across-groups.md) §10): its
`fromParticipantId` and `toParticipantId` are then the same person, and it
changes nobody's balance. Show it as "Between your own places" rather than as
somebody paying themselves. An account holder or owner asked to merge finds the
question in `GET /api/merges` ([Merging two places](#merging-two-places)); its
notification kinds, `merge.requested` and `merge.confirm_requested`, are still
left out of `/api/notifications`. Editing one through the PATCH below needs two
different people, like any other, and clears the flag.

Every read that carries a `category` carries a `subcategory` beside it, which
is null far more often than not: the second level is optional everywhere, and
an expense filed under a category with nothing beneath it is complete rather
than half-entered. A write may send one, and the server refuses a pair that
does not agree — `restaurants` + `fuel` is a 422, and so is a subcategory hung
on free text an import kept verbatim.

The group read also carries `profile` (`description`, `icon`, `iconColor` via
`getGroupProfile`), which `GroupAccess` deliberately omits, and two answers
about [earlier versions](#earlier-versions): `copyOf` (`{name, asOf, asked}`, or
null) says what the group was copied from while its screen still says so, and
`earlierVersions` (`{count, newest, keeping}`) is null for whoever may not open
them, a key included.

A participant row depends on who is reading it, in the group read and in
`/participants` alike:

| Reader                                                      | `email`      | `userId`     | `hasAccount` |
| ----------------------------------------------------------- | ------------ | ------------ | ------------ |
| A signed-in owner or member                                 | string, null | string, null | —            |
| An API key, on the group read (`/participants` refuses one) | string, null | string, null | —            |
| A guest (an invitation link)                                | —            | —            | boolean      |

A guest's rows carry neither the address nor the account id — the keys are
absent, not null — and `hasAccount` says the one thing the id was read for:
whether this person signs in or is a name somebody typed. An invitation link
is a credential that gets forwarded, and the owner's sign-in address is copied
onto their participant row when the group is made; whoever the link reached
has no use for either. `id`, `displayName`, `role` and the invitation fields
are the same for everybody. A signed-in reader's rows are unchanged, which is
the shape a native client decodes. Beside it they carry two marks:
`awaitingAnswer`, an account was asked to take this place and has not answered,
and `savedPayouts`, there are payout details on it that ending its access would
delete. The second says that they are there and never what they are, only for a
place the reader could end, and is always false for a key.

The two statistics reads answer with the whole screen rather than one window of
it. Three ranges, every currency and the all-time records come out of the same
rows, so a range switcher costs no round trip and two blocks cannot show
figures read at different instants. Percentages cross as JSON numbers: they are
ratios the server has already rounded to the decimal the screens print, not
money, and nothing downstream does arithmetic on them. Every amount is still a
string of minor units.

The group read carries the same balances twice, on purpose. `rows` and
`suggestions` are flattened across currencies, which is what a group with one
currency reads; `currencies` keeps them apart, each entry holding that
currency's own members, transfers, spend and the reader's position in it. A
group balancing in three currencies has three of everything and never a total,
so the flat lists cannot answer for it — and regrouping them on the client
would put an ordering the server has already decided back in the client's
hands.

`currencies.length` is also the rule for which overview a group gets: more than
one and the screen collapses per currency, which is the shape that exists to
stop a group's balances growing by a screenful per currency. Count it rather
than reading the group's `currencyMode` — a group kept in separate currencies
that has so far only spent in one is a one-currency group today, whatever it is
configured to become.

`categorize` exists because the browser does not need it. The web runs the
same classifier locally, between keystrokes and with the network gone, and a
phone cannot have that without carrying the rules — three and a half thousand
lines of merchants and phrases that grow every week. Transcribing them into a
second language is how the two ends start disagreeing about what `Migros` is,
which is why the category vocabulary is read from the message catalogues
rather than copied. So the phone asks, debounced, and does without an answer
when it cannot reach the server. Only the deterministic pass runs: the
semantic one needs an embedder in a worker, and the browser does not wait for
it either — what a reader sees first is this.

`settle-up` fills `lastSettled` only when nothing is left to settle — it is the
one screen with room for it. Read an empty list as "no room for it here", never
as "this group has never settled anything".

It also carries `payoutHints`: how to pay each debt the reader has been told
they owe, matched to a row by `participantId` **and** `currency`. One hint per
debt rather than per person, because a payment code is made of a debt — in a
group balancing in two currencies you can owe the same person twice, and one
code naming one amount would be wrong on one of those rows. `methods` is the
recipient's whole list in their own order; which of them the reader can
actually use is a fact about the reader, and this side of the wire knows none
of it. `qr` is built only for a bank transfer and only when the standard has
everything it needs, and `qrMissing` says why there is none when that is
something the reader can act on — otherwise it is null and stays silent.

The payee can be a guest. Their details are kept on their place in the group and
read the same way; there is no route to write them, which guests do on the web.

These details are readable by exactly the people who owe their owner money,
and that is structural rather than checked: a recipient reaches the list only
by appearing in a transfer the group's own balances say the reader owes. There
is no route that takes a name and answers with an IBAN, and adding one would
be the mistake.

Who reads `payoutHints`, and how much of it:

| Reader                       | `payoutHints`                                                  |
| ---------------------------- | -------------------------------------------------------------- |
| A signed-in owner or member  | One per debt they owe: `methods` with each `detail`, and codes |
| A guest (an invitation link) | The same — the detail to pay into and its code                 |
| An API key, at any scope     | Always `[]`; the transfers are unchanged                       |

A guest keeps the IBAN and the payment code of the people they owe, so that a
group whose members are not all on the app can still pay each other. That is a
decision rather than an oversight, and it has a cost worth naming: a guest can
record an expense "paid by X, split on me", which is a debt to X, which is X's
details. What a hint never carries, for anybody, is a postal address as a
field of its own. The one standard that needs one, the Swiss QR-bill, embeds
the creditor's address in its payload — a scanned code shows it, which is the
standard's own requirement — and nothing else in the response spells it out.

A key never reads a hint; why is under [API keys](#api-keys).

`transactions` takes the web list's own filters, under the same names its URL
uses, and answers with pages that are already narrowed and ordered. Every one
is optional, and a request with none of them is answered exactly as it always
was — newest first, with the three-part cursor an older client already holds.

| Parameter | Repeats | Meaning                                                                                                                                                                                                                                                          |
| --------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `q`       |         | Search, at most 200 characters. Trimmed, compared in lower case and without folding accents, as a plain substring — `%` and `_` are themselves. Matches an expense's description, a repayment's title and note, and the date as the reader's notation writes it. |
| `kind`    | yes     | `expense`, `revenue`, `settlement`; any of.                                                                                                                                                                                                                      |
| `cat`     | yes     | A category as stored; the empty string is uncategorised, which takes repayments with it.                                                                                                                                                                         |
| `sub`     | yes     | A `category.subcategory` pair.                                                                                                                                                                                                                                   |
| `when`    |         | `month` or `year` (counted from today in the group's timezone), or `custom` with `from` and `to` as `YYYY-MM-DD`, both inclusive. A date that is not one is ignored.                                                                                             |
| `min`     |         | Lowest magnitude, in major units of each row's own listed currency (`12.50`, `12,50`). Ignored when it is not a number.                                                                                                                                          |
| `max`     |         | Highest magnitude, likewise.                                                                                                                                                                                                                                     |
| `by`      | yes     | A participant who paid; any of. A repayment's payer is the person who paid it back.                                                                                                                                                                              |
| `with`    | yes     | A participant the row involves at all; any of. An expense they paid or carry a share of, a repayment at either end. What a person's page opens the list on. Each row carries the same as `people`, its participant ids.                                          |
| `pos`     | yes     | What the row left the reader holding: `owe`, `back`, `flat`. A repayment is always `flat`.                                                                                                                                                                       |
| `only`    | yes     | `series`, `foreign`, `receipt`; all of them together.                                                                                                                                                                                                            |
| `sort`    |         | `oldest`, or `largest` (by magnitude, newest first among equals). A `largest` cursor carries a fourth part, the amount it resumes at.                                                                                                                            |

Unknown values of `kind`, `when`, `pos`, `only` and `sort` are dropped, the way
the web drops them from a hand-edited link. A filter too large to be a question
— a `q` over 200 characters, more than 64 categories, payers or people — is refused
with 400 rather than quietly shortened. Keep the cursor with the filter it came
from: a cursor fed back under another `sort` restarts the list from the top.

`count` (any value) answers `{ count }` over the same filter instead of a page,
ignoring `cursor`, `limit` and `sort`. It is what the web's filter sheet shows
on its apply button, and it costs two `COUNT`s rather than a list.

Besides what the phone's row draws, each row carries what the web's desktop
table spreads into columns: `receipts`, how many files are attached (the
`receipt` flag is `receipts > 0`, kept for the clients that read it);
`payerNames`, in the order of `payers`, a removed person's included; `split`,
`{ method, sharers }` for an expense and null for a repayment; and `method`, how
a repayment was paid as recorded — a payment-method code or free text — and
null when nobody said, or on an expense.

## Writes

| Method | Path                                                                    | Body                                                                                                                                                                                                                                                                                                          |
| ------ | ----------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/groups/:groupId/expenses`                                         | `expenseInputSchema` → 201 `{expenseId}`. Takes `Idempotency-Key` — see below                                                                                                                                                                                                                                 |
| PATCH  | `/api/groups/:groupId/expenses/:expenseId`                              | `expenseInputSchema` (full replace, like `updateExpense`) → `{ok, version}`. Takes `If-Match`; 409 when somebody else changed it first — see below. Somebody removed from the group since may stay on the expense; naming a removed person it did not already have is a 422 `participantNotInGroup`           |
| DELETE | `/api/groups/:groupId/expenses/:expenseId/attachments/:attachmentId`    | → `{ok: true}`; the file goes with it and there is no undo, so ask first                                                                                                                                                                                                                                      |
| DELETE | `/api/groups/:groupId/expenses/:expenseId`                              | soft delete                                                                                                                                                                                                                                                                                                   |
| POST   | `/api/groups/:groupId/expenses/:expenseId/restore`                      | undo for the delete; the expense comes back under its own id, payers and shares intact                                                                                                                                                                                                                        |
| POST   | `/api/groups/:groupId/expenses/:expenseId/comments`                     | `{id, body, replyToId?}` → 201 `{comments, writable}`; `id` is a UUID the client makes, and the same one sent twice adds one comment                                                                                                                                                                          |
| PATCH  | `/api/groups/:groupId/expenses/:expenseId/comments/:commentId`          | `{body}` → `{comments, writable}`; the caller's own only                                                                                                                                                                                                                                                      |
| DELETE | `/api/groups/:groupId/expenses/:expenseId/comments/:commentId`          | → `{comments, writable}`; the caller's own, or anybody's for the group's owner                                                                                                                                                                                                                                |
| POST   | `/api/groups/:groupId/expenses/:expenseId/comments/:commentId/restore`  | undo for the delete, for whoever deleted it → `{comments, writable}`                                                                                                                                                                                                                                          |
| PUT    | `/api/groups/:groupId/expenses/:expenseId/comments/:commentId/reaction` | `{emoji, on}` → `{comments, writable}`; one of the twelve in `src/modules/comments/reactions.ts`                                                                                                                                                                                                              |
| POST   | `/api/groups/:groupId/expenses/:expenseId/comments/seen`                | → `{ok: true}`; what the caller was told about this entry's comments is read                                                                                                                                                                                                                                  |
| POST   | `/api/groups/:groupId/settlements`                                      | `settlementInputSchema` → 201 `{settlementId}`. Takes `Idempotency-Key` — see below. May name somebody removed from the group only to settle what they still owe or are owed, and for no more than it — 422 otherwise                                                                                         |
| PATCH  | `/api/groups/:groupId/settlements/:settlementId`                        | `settlementInputSchema` (full replace, like `updateSettlement` — an omitted `paymentMethod` clears it) → `{ok, version}`. Takes `If-Match`, exactly as the expense PATCH does. Like the expense PATCH, keeps a removed person already on it and refuses (422 `participantNotInGroup`) moving it onto one      |
| DELETE | `/api/groups/:groupId/settlements/:settlementId`                        | soft delete                                                                                                                                                                                                                                                                                                   |
| POST   | `/api/groups/:groupId/settlements/:id/restore`                          | undo for the delete                                                                                                                                                                                                                                                                                           |
| POST   | `/api/groups`                                                           | `createGroupSchema` → 201 `{groupId, participantId}`. `ownerDisplayName` defaults to the account name. `knownPeople: [handle]` asks those people into it — see [Known people](#known-people)                                                                                                                  |
| PATCH  | `/api/groups/:groupId`                                                  | `updateGroupSchema` fields when `name`/`timezone` are present, and/or `{archived: boolean}` — either half may come alone. Un-archiving skips the recurring occurrences that fell due meanwhile.                                                                                                               |
| DELETE | `/api/groups/:groupId`                                                  | **hard** delete, like the web's danger zone. Its earlier versions, if any, are held 30 days for the deleting owner to restore as a new group ([Earlier versions](#earlier-versions)), as on the web under Settings → Data → Deleted groups                                                                    |
| POST   | `/api/groups/:groupId/participants`                                     | `{displayName, email?}` → 201 `{participantId}`                                                                                                                                                                                                                                                               |
| POST   | `/api/groups/:groupId/known-people`                                     | `{handle}` → 201 `{participantId, displayName, asked}`                                                                                                                                                                                                                                                        |
| PUT    | `/api/groups/:groupId/participants/:id/link-request`                    | `{handle}` → `{askedName}`; asks an account to take a guest's place                                                                                                                                                                                                                                           |
| DELETE | `/api/groups/:groupId/participants/:id/link-request`                    | → `{ok: true}`; takes the question back                                                                                                                                                                                                                                                                       |
| POST   | `/api/groups/:groupId/merge`                                            | `{placeId, otherId, name?}` → `{status, mergeId}`; owner only                                                                                                                                                                                                                                                 |
| POST   | `/api/groups/:groupId/merges/:mergeId`                                  | `{answer, name?}`: one answer to a merge, or its undo                                                                                                                                                                                                                                                         |
| POST   | `/api/groups/:groupId/versions/:versionId/copy`                         | `{you, name}` → 201 `{groupId, asked}`                                                                                                                                                                                                                                                                        |
| POST   | `/api/deleted-groups/:id/versions/:versionId/copy`                      | the same, for a group the account deleted                                                                                                                                                                                                                                                                     |
| PATCH  | `/api/groups/:groupId/participants/:id`                                 | `{displayName, email?}`                                                                                                                                                                                                                                                                                       |
| DELETE | `/api/groups/:groupId/participants/:id`                                 | soft remove; revokes their invitation and guest sessions. 422 while they still owe or are owed anything, in any currency — settle up first. On the caller's own row this is leaving — see [Leaving a group](#leaving-a-group)                                                                                 |
| POST   | `/api/groups/:groupId/participants/:id/restore`                         | undo for the remove (the invitation stays gone — only its hash was kept)                                                                                                                                                                                                                                      |
| POST   | `/api/groups/:groupId/participants/:id/invitation`                      | `{expiresInDays?}` → 201 `{url, expiresAt}`, shown once                                                                                                                                                                                                                                                       |
| DELETE | `/api/groups/:groupId/participants/:id/invitation`                      | revoke                                                                                                                                                                                                                                                                                                        |
| POST   | `/api/groups/:groupId/join-link`                                        | `{expiresInDays?}` → 201 `{url, expiresAt}`, shown once, owner only                                                                                                                                                                                                                                           |
| DELETE | `/api/groups/:groupId/join-link`                                        | revoke, owner only                                                                                                                                                                                                                                                                                            |
| POST   | `/api/groups/:groupId/recurring`                                        | `recurringInputSchema` → 201 `{id, added, addedFrom, next}`. Takes `Idempotency-Key`. A split, payers or rate that makes no valid entry, or somebody not in the group, is a 422. Dates already due in the group's zone are added at once: `added` of them, from `addedFrom`; `next` is null when none is left |
| PUT    | `/api/groups/:groupId/recurring/:templateId`                            | `recurringInputSchema` (full replace, the `POST` body) → `{id, next, paused}`; changes the template for the entries still to come and never the ones it added. Refused as `POST` is, and 422 for an end before its start. See [Changing a recurring expense](#changing-a-recurring-expense)                   |
| PATCH  | `/api/groups/:groupId/recurring/:templateId`                            | `{paused: boolean}`; resuming skips what fell due while paused and picks up at the first occurrence still to come                                                                                                                                                                                             |
| DELETE | `/api/groups/:groupId/recurring/:templateId`                            | delete the template; generated expenses stay                                                                                                                                                                                                                                                                  |
| POST   | `/api/groups/:groupId/recurring/:id/restore`                            | undo for the delete; within ten minutes nothing is lost, later it picks up at the first occurrence still to come                                                                                                                                                                                              |
| POST   | `/api/groups/:groupId/reminders`                                        | `{toParticipantId, message, logToActivity?}` → `RemindResult`; the debt and channel are re-derived server-side, refusals are 422                                                                                                                                                                              |
| PUT    | `/api/groups/:groupId/mute`                                             | `{muted: boolean}` — per-user, needs an account                                                                                                                                                                                                                                                               |
| POST   | `/api/notifications/read`                                               | `{ids?: [uuid]}`; omit to mark all read                                                                                                                                                                                                                                                                       |
| PUT    | `/api/notifications/preferences`                                        | the category booleans, and optionally `email`; `comments` and `email` stay as they are when left out                                                                                                                                                                                                          |
| POST   | `/api/seat-requests/:id/accept`                                         | Accept → `{groupId, groupName, entryCount}`; the seat is the caller's. 410 `requestGone` for anything else                                                                                                                                                                                                    |
| POST   | `/api/seat-requests/:id/decline`                                        | Not me → `{groupName, inviterName}`; the seat stays a plain name and whoever asked is told                                                                                                                                                                                                                    |
| DELETE | `/api/seat-requests/:id/decline`                                        | undo for Not me → `{ok: true}`, while nothing has moved since                                                                                                                                                                                                                                                 |
| PATCH  | `/api/profile`                                                          | `{name?, locale?, accentColor?: accent name, dateFormat?, numberFormat?, preferredCurrency?: code\|null, favoriteCurrencies?: [code], sharesLiveEntries?: boolean}` — any subset; `accentColor` is one of the seven names in `docs/appearance.md`, `"coral"` clears it                                        |
| GET    | `/api/profile/payouts`                                                  | the caller's own `{methods, address}` — how they want to be paid back; never anybody else's                                                                                                                                                                                                                   |
| PUT    | `/api/profile/payouts`                                                  | `{methods?: [{method, detail}], address?: {...}\|null}`; the whole ordered list, 422 `{method, reason}` on a rejected detail                                                                                                                                                                                  |
| GET    | `/api/profile/avatar`                                                   | the caller's own photo, or 404; never anybody else's                                                                                                                                                                                                                                                          |
| POST   | `/api/profile/avatar`                                                   | `multipart/form-data` with `file`; type is sniffed, 1 MB cap, replaces and sweeps the old one                                                                                                                                                                                                                 |
| DELETE | `/api/profile/avatar`                                                   | 204; the account goes back to its initial                                                                                                                                                                                                                                                                     |
| PUT    | `/api/profile/password`                                                 | `{newPassword, currentPassword?}` → `{ok: true}`                                                                                                                                                                                                                                                              |
| DELETE | `/api/assistants/:grantId`                                              | → `{ok: true}`; disconnects one assistant                                                                                                                                                                                                                                                                     |
| —      | `/api/backup/*`                                                         | see [Cloud backup](#cloud-backup)                                                                                                                                                                                                                                                                             |
| DELETE | `/api/push/subscriptions/:id`                                           | forget one device by its row id — the endpoint form is how a browser unsubscribes itself                                                                                                                                                                                                                      |
| POST   | `/api/parse`                                                            | `{text, fallbackCurrency?}` → `{amountText, currency, description, amountMinor}`. Names no group and reads no row — see [Parsing a sentence](#parsing-a-sentence)                                                                                                                                             |

Every restore refuses a row that is not deleted, so a client may replay one
safely: a second call answers 404 rather than writing a second event about
something that never left.

An entry whose type was changed was replaced, not deleted: its deletion carries
`replacedBy`. Restoring it would count the same money twice, so that is refused
with **409** and `code: "entryReplaced"`. A client can leave its Undo out for
such a line. Changing the type back is on the web's Activity screen only.

### Splits with adjustments

`splitMethod` may be `adjustment`: split equally, except that some people pay a
fixed amount more or less. Each of `splitEntries` then carries a signed string of
minor units (`"500"`, `"-200"`, and `"0"` or nothing for an equal part). The
adjustments come off the total, the rest is split equally, and each is added
back ([financial-correctness.md](financial-correctness.md#equally-with-adjustments)).
Adjustments that add up to more than the total, or that leave somebody under
zero, are a 422.

A client that knows the method says so on every request:

```
Balancia-Split-Methods: adjustment
```

**Without that header** the server assumes a client written before the method,
such as the published iPhone app, and never names it:

- The expense list and read, a recurring template's read, `split.method` on
  `/transactions`, a merge preview's `sharedExpenses` and an activity line's
  `metadata.splitMethod` all say `exact`. `splitInput` and `splitEntries` carry
  the amounts the adjustments came to, in the stored order.
- An expense `PATCH` or a template `PUT` that sends those amounts back as
  `exact`, with the same total and currency, **keeps the stored adjustments**.
  So an older client can rename, re-date or recategorise such an entry without
  flattening its split. A part of zero may be left out.
- Any other split in that write — a figure changed, somebody added or removed, a
  new total, another method — is what the person asked for, and replaces the
  adjustments.

Creating needs no header: a client that sends `adjustment` knows it. One place
is not translated: the `entries` events of the live stream, which describe a
form somebody is still filling in, carry the method as it is.

### Comments

What the group writes to each other about one expense or income
([comments.md](comments.md)). A guest reads and writes as a member does; an API
key does neither.

Every read and every write but `seen` answers with all the comments as they
stand, so a client replaces its list and never patches one in:

```json
{
  "comments": [
    {
      "id": "…",
      "body": "<@participant-id> do you still have the receipt?",
      "author": { "id": "participant-id", "name": "Ada" },
      "mine": true,
      "canDelete": true,
      "createdAt": "2026-12-27T11:16:38.210Z",
      "edited": false,
      "replyTo": { "id": "comment-id" },
      "mentions": [{ "id": "participant-id", "name": "Finn", "me": false }],
      "reactions": [{ "emoji": "👍", "mine": false, "names": ["Finn"] }]
    }
  ],
  "writable": true
}
```

- **`writable`** is whether to draw the field: the reader has a place in the
  group, and the group is not archived. A write to an archived group is 409
  `groupArchived`.
- **`body`** is plain text, 1 to 6,000 characters once trimmed. A mention is
  `<@participant-id>` inside it, the id in lower case, and `mentions` has the
  name each one stands for now. An id with no entry there is somebody unknown.
- **`author`** is null once the place it was written from is gone, `replyTo` is
  null on a comment that answers nothing, and `replyTo.id` is null when what it
  answered has been deleted since.
- **`on`** says which way a reaction goes, so a repeated request changes nothing.
- Say **`seen`** once the comments are on screen. It marks those notifications
  read, which also stops the email about them. A guest has none and gets the
  same answer.

There is no push for a new comment to an open screen. The web asks for the list
again every twenty seconds while the entry is being looked at.

The inbox leaves the three kinds out until a client asks for them with
`GET /api/notifications?include=comments`, which changes the list and `unread`
alike. A build from before them then keeps the inbox it can draw. `entityId` is
the comment, `actorLabel` who wrote it, and `payload` is `{kind: "comment",
groupName, expenseId, description}`: who and on what, never the words.

### Known people

Accounts the reader already shares another group with, to add without typing a
name or sending a link. The design is
[design/people-across-groups.md](design/people-across-groups.md).

```json
{
  "people": [
    {
      "handle": "…",
      "name": "Blaise",
      "hue": 212,
      "guest": false,
      "groups": ["Ski trip"]
    }
  ]
}
```

- **`handle`** is the only way to name somebody back. It is sealed, works for
  this reader alone, and is not an account id. Do not keep one.
- **Whoever may add nobody gets an empty list**, not a refusal, so a member's
  sheet simply draws no picker.
- **`POST …/known-people`** makes the place at once. `asked` says whether an
  account was asked to take it; the place is theirs when they accept
  ([Requests to take a seat](#requests-to-take-a-seat)).
- **`…/participants/:id/link-request`** asks the same about a place that is
  already there. `DELETE` takes the question back, and answers the same when
  there is nothing to take back.
- **`knownPeople`** on `POST /api/groups` asks them as the group is made. A key
  that sends any is refused with 403.

### Merging two places

Somebody who is in one group twice, as a guest and with an account, made one.
What it moves and why nobody else's balance does is §10 of
[design/people-across-groups.md](design/people-across-groups.md).

`GET …/merge?place=&with=` is an owner's look before they ask, in either order:

```json
{
  "preview": {
    "groupName": "Flat",
    "kept": { "id": "…", "name": "Ben" },
    "merged": { "id": "…", "name": "Benji" },
    "keptPositions": [{ "currency": "EUR", "before": "0", "after": "-3000" }],
    "mergedPositions": [{ "currency": "EUR", "before": "-3000", "after": "0" }],
    "others": [
      {
        "id": "…",
        "name": "Ada",
        "positions": [{ "currency": "EUR", "amount": "3000" }]
      }
    ],
    "sharedExpenses": [
      {
        "description": "Dinner",
        "amount": "9000",
        "currency": "EUR",
        "splitMethod": "equal",
        "keptShare": "3000",
        "mergedShare": "3000",
        "others": [{ "name": "Ada", "share": "3000" }]
      }
    ],
    "counts": { "expenses": 1, "repayments": 0, "recurring": 0 },
    "conflicts": {
      "expenses": ["Dinner"],
      "recurring": [],
      "repayments": [
        {
          "amount": "500",
          "currency": "EUR",
          "settledOn": "2026-12-02",
          "fromMerged": true
        }
      ]
    },
    "ownerAsked": false,
    "ownerName": "Ada",
    "readerIsAccount": false
  }
}
```

`POST …/merge` with `{placeId, otherId, name?}` answers `{status, mergeId}`:
`done` when the owner is the account whose place it is, `awaiting_account` when
that account has to agree. `name` is the name that stays, honoured only from the
account holder and only when it is one of the two.

`GET /api/merges` is what waits for the reader, newest first:

```json
{
  "merges": [
    {
      "mergeId": "…",
      "groupId": "…",
      "groupName": "Flat",
      "keptId": "…",
      "keptName": "Ben",
      "mergedId": "…",
      "mergedName": "Benji",
      "askerName": "Ada",
      "askedAs": "account",
      "createdAt": "2026-12-27T11:16:38.210Z",
      "you": "…",
      "preview": {},
      "refusal": null
    }
  ]
}
```

`askedAs` is `account` for the holder of the place and `owner` for an owner
confirming a merge with a conflict. When `preview` is null, `refusal` is the
sentence that says why, and Keep both is the only answer left.

`POST …/merges/:mergeId` takes one `answer`:

| `answer`      | Whose it is                           | Answers with                           |
| ------------- | ------------------------------------- | -------------------------------------- |
| `confirm`     | an owner, where `askedAs` is `owner`  | `{status, mergeId}`                    |
| `accept`      | the account holder; `name` may choose | `{status, mergeId}`                    |
| `decline`     | either, for "Keep both"               | `{ok: true}`                           |
| `undoDecline` | the Undo for that                     | `{ok: true}`; the question waits again |
| `undo`        | the two who agreed, for thirty days   | `{ok: true}`                           |

A refusal is 409 with a sentence to show and a `code`: `mergeSamePlace`,
`mergeTwoAccounts`, `mergeNeedsAccount`, `mergeMovesOthers`, `mergeGone` (not
waiting for this reader, for any reason), `mergeUndoExpired`, `mergeUndoEdited`,
`mergeUndoRepaymentEdited`, `mergeUndoNotYours`.

"This is also me", which folds in the guest place a browser holds the link to,
is not here. It is proved by that browser's guest cookie, and the app has none.

### Earlier versions

What the group looked like on a day that was kept
([design/group-snapshots.md](design/group-snapshots.md)). `permissions` on the group read
says who may: `viewEarlierVersions` to open one, `copyEarlierVersion` to make a
new group from it.

`GET …/versions` answers `{keeping, today, count, recent, monthly}`, the last
two being lists of rows:

```json
[
  {
    "kind": "version",
    "id": "…",
    "coversDay": "2026-12-26",
    "entryCount": 14,
    "lastChangedBy": { "name": "Ben", "isReader": false }
  },
  { "kind": "quiet", "from": "2026-12-20", "to": "2026-12-25" }
]
```

`GET …/versions/:versionId` answers `{version}` with `id`, `coversDay`,
`takenAt`, `entryCount`, `canCopy`, `refusal` and `day`:

```json
{
  "groupName": "Flat",
  "peopleCount": 3,
  "balances": [
    {
      "currency": "EUR",
      "entries": [
        { "participantId": "…", "displayName": "Ada", "amount": "3000" }
      ]
    }
  ],
  "entries": [
    {
      "kind": "expense",
      "id": "…",
      "date": "2026-12-26",
      "description": "Dinner",
      "amount": "9000",
      "currency": "EUR",
      "from": ["Ada"],
      "to": null
    }
  ],
  "hidden": 0
}
```

`kind` is `expense`, `income` or `repayment`. At most 200 entries come, and
`hidden` counts the rest. When this server cannot read the kept file, `day` is
null, `canCopy` is false and `refusal` is a code.

`GET …/copy` answers `{preview}` with `groupName`, `coversDay`, `entryCount`,
`peopleCount`, `receipts` (`{total, available}`), `recurring`,
`recurringSkipped`, `you` (`{id, displayName}` or null), `places` and `asked`,
both lists of `{id, displayName}`. `POST` takes `{you, name}`: the id of the
reader's place in the copy, and what to call it. `asked` in its answer is how
many people were asked to take their places in the new group.

A copy refused is 422 with `{code}` and no sentence, for the client to word:
`not-an-export`, `too-new`, `invalid`, `unknown-place`, `invalid-name`,
`failed`. `gone` is a 404 that still carries its code. Making one spends the
same allowance as on the web.

`/api/deleted-groups` is the same for groups the account deleted. The list is
`{groups: [{id, name, timezone, deletedAt, expiresAt, daysLeft, versions}]}`,
where `versions` is a count; one group is `{group, count, recent, monthly}`.
Nobody is asked into a restored group, so its `asked` is 0.

### Password, receipts and assistants

- **Password.** `hasPassword` on `GET /api/profile` says which of two forms to
  draw. With one, `PUT /api/profile/password` needs `currentPassword`. The
  session that asks stays and every other one ends. Every refusal is a **422**
  with a sentence, and a `code` where it is about the account: `wrongPassword`,
  `noPassword`, `passwordAlreadySet`. A wrong password is not a 401, because
  here a 401 means the session is over.
- **Receipts.** `DELETE …/attachments/:attachmentId` is for whoever may edit the
  entry, a guest included.
- **Assistants.** `GET /api/assistants` lists what the account connected through
  [`/mcp`](ai-agents.md): `enabled`, the `address` to give one, and
  `connections` as `{id, clientName, clientHost, scope, groupId, groupName,
createdAt, lastUsedAt}`. `scope` is `read` or `write`; a null `groupId` is
  every group, and a `groupId` with a null `groupName` is a group the account
  has left, where the connection opens nothing. Disconnecting answers `{ok: true}` whether or not there was
  something to disconnect.

### Cloud backup

The owner's encrypted copies in a cloud of their own
([cloud-backup.md](cloud-backup.md)). All of it is the signed-in account's.

| Method | Path                                       | Body and answer                                                                                                                        |
| ------ | ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/backup`                              | `BackupScreen` as `src/modules/backup/view.ts` has it, and `runs`: the last ten of each destination, by its id                         |
| PUT    | `/api/backup/key`                          | `{recipient}` → `{fingerprint}`                                                                                                        |
| POST   | `/api/backup/destinations/test`            | `{provider, credentials}` → `{ok: true}`; keeps nothing                                                                                |
| POST   | `/api/backup/destinations`                 | `{provider, credentials, frequency, keepLast, retention, excludedGroupIds, includeReceipts, replaces?}` → 201 `{id}`, first run queued |
| POST   | `/api/backup/destinations/:id/setup`       | the same without the first two → `{id}`; ends a connection that waits in `pendingSetup`                                                |
| PATCH  | `/api/backup/destinations/:id`             | any of `frequency`, `keepLast`, `retention`, `excludedGroupIds`, `includeReceipts`, `paused` → `{ok: true}`                            |
| DELETE | `/api/backup/destinations/:id`             | → `{ok: true}`; what it already holds stays                                                                                            |
| PUT    | `/api/backup/destinations/:id/credentials` | `{credentials}` → `{ok: true}`                                                                                                         |
| POST   | `/api/backup/destinations/:id/run`         | → `{started}`; false when one is already under way                                                                                     |
| GET    | `/api/backup/destinations/:id/retention`   | `?keep=N` → `{count}`: how many backups going back to a count of N would delete                                                        |
| POST   | `/api/backup/receipts-estimate`            | `{excludedGroupIds}` → `{count, bytes}`                                                                                                |
| POST   | `/api/backup/oauth/:kind/begin`            | `{reconnect?, clientId?, clientSecret?}` → `{url}`                                                                                     |
| POST   | `/api/backup/oauth/:kind/complete`         | `{state, code}` → `{connected: destinationId}` or `{reconnected: true}`                                                                |
| GET    | `/api/backup/destinations/:id/files`       | → `{files: [{name, takenAt}]}`; `…/files/:name` is the encrypted file                                                                  |
| POST   | `/api/backup/restore`                      | makes a group from one the client decrypted; see `src/app/api/backup/restore/route.ts`                                                 |

**Never send the private half of a recovery key.** `recipient` is the public
`age1…` line. A private key sent there is refused as `invalidKey`, but by then
it has left the phone.

`credentials` is what the provider's schema in `src/modules/backup/providers.ts`
asks: `s3`, `webdav` and `proton_drive` are typed; `google_drive`, `dropbox` and
`onedrive` are connected by a trip, and a plain 422 if sent here. No answer has
any of it back.

A refusal is **422 `{code, detail}`** and no sentence. The codes are
`BACKUP_ERROR_CODES` in `errors.ts` (`reconnect`, `app`, `forbidden`, `quota`,
`not_found`, `unreachable`, `rate_limited`, `endpoint_blocked`, `unavailable`,
`no_key`, `interrupted`, `unknown`) and those about what was asked: `invalidKey`,
`noKey`, `tooMany`, `notFound`, `invalidDetails`, `held`. `detail` may be empty;
it is English, and only what Balancia can say itself. A destination that is
somebody else's is `notFound`, as one that never existed is. A 422 with an
`error` and no `code` is a body that does not fit.

A run in `runs` is `{id, trigger, status, startedAt, finishedAt, groupCount,
bytes, objectName, receiptsWritten, receiptsPending, errorCode, errorDetail}`,
with `trigger` `schedule` or `manual` and `status` `running`, `succeeded`,
`unchanged` or `failed`.

**Connecting Google Drive, Dropbox or OneDrive** (`:kind` is `google`, `dropbox`
or `microsoft`) is a trip through the provider's own page:

1. `begin`, with a JSON body even if it is `{}`. Open the `url` in an
   `ASWebAuthenticationSession` whose callback scheme is `balancia`. The answer
   sets a cookie on `/api/backup/oauth` that lasts ten minutes: keep it in the
   session that asked.
2. The session ends at `balancia://backup-connected`, with `code` and `state`,
   or with `error`: `denied` for somebody who pressed Cancel, `failed` for
   anything else.
3. `complete` with both values as they came, to the same `:kind`. A cookie that
   is missing, used, too old, or somebody else's is 422 `expired`: begin again.
   The cookie is spent by the first try, whatever comes of it.

`connected` names a destination in `pendingSetup`. It does nothing until
`…/setup` says which groups and how often, and is swept away after a day.

### Hearing of changes

`liveMark` on the group read is how far that answer had read. Hand it back as
`GET /api/groups/:groupId/live?since=…` and the stream says how many changes by
other people have come since ([live-updates.md](live-updates.md)). It is taken
before anything else in the answer, belongs to that one answer and that one
reader, and is replaced by the next read's. It is null on a demo, and for an
API key, which the stream refuses.

`sharesLiveEntries` on the profile is the switch "Show my groups what I am
adding" ([live-updates.md](live-updates.md#entries-being-written)).

### Email about what waits

`GET /api/notifications/preferences` carries `email` beside the six categories,
only where this server sends email; without it, draw no switch. It says whether
a reminder, a request, or a comment naming or answering the account that it has
not read after ten minutes is emailed
as well ([notifications.md](notifications.md#emailed-while-it-waits)), and is
true until somebody turns it off.

`PUT` takes it as an optional boolean. `comments`, the newest of the six, is
optional too. A client that sends the first five and nothing else keeps working
and changes neither.

### Changing a recurring expense

`PUT /api/groups/:groupId/recurring/:templateId` is `updateRecurringExpense`,
the web form's Edit. It starts the rule again from the body's `startDate`, held
to no earlier than `editEarliest` — the day after the last entry the template
added, or today in the group's zone if that is later — so an edit never lands
on a day already over and the worker never back-fills one. `next` in the answer
is the edited rule's first date from there, or null when it has none left.
Entries the template already added are never touched, and a paused template
stays paused.

Send `editFrom` from the `GET` as `startDate` to change only what the template
holds — an amount, a split — and its next date stays where it was: it is the
first day of the period the next date falls in (its week, or its month), so an
every-two-months rule keeps its months, and moving the day of a monthly rule
moves it within that month rather than adding a second entry to the month just
paid or skipping the next.

Writes require the group to be active (`requireActive`), matching the actions
— except the group's own PATCH/DELETE, which must work on an archived group
(restoring is a write too). The pre-existing routes complete the picture for a
mobile client: receipts upload to `POST /api/groups/:groupId/attachments`,
`GET /api/groups/:groupId/export?format=json|csv|xlsx` downloads the group,
and `GET /api/rates?from&to&on` suggests an exchange rate.

An upload refusal is `{error, code}`: **413** with `fileTooLarge` when the
body passes `UPLOAD_MAX_BYTES` — counted as it arrives, so a chunked upload
gets the same answer — and **400** with `fileEmpty`, `fileType` or
`groupStorageFull`, the last when the group already holds its 2 GiB or 5,000
receipts. The server stores the bytes it is sent, so a native client should
strip a photo's EXIF block itself, as the web app does before uploading. The
export answers **429** with `Retry-After` after ten requests an hour from one
person for one group.

### Leaving a group

A member leaves with `DELETE /api/groups/:groupId/participants/:id` on their
own row — the `participantId` the group read hands back. It is the removal the
owner has, asked for by the person it removes, so it needs no permission over
anybody else, and it keeps every guarantee removal has:

- **Square first.** 422 while they owe or are owed anything, in any currency,
  with a sentence in the second person:
  `{"error": "You still have money outstanding in this group. Settle up first, then leave."}`
- **History kept.** Their entries keep their name; the row is soft-removed.
- **Membership gone.** The group drops out of `GET /api/groups` and every read
  of it is the anonymous 404 from then on. The way back is an invitation, or
  the owner's Restore (`POST …/participants/:id/restore`) on the line it
  writes in Activity.

Who may: `permissions.leaveGroup` in the group read says it, and is true for a
member only.

- **The owner** is refused with 409 `ownerCannotLeave`. Ownership passes on
  only when the owner closes their account, so the sentence points at what is
  left to them: archive the group, or delete it.
- **A guest** is refused with 403 `noPermission`. A guest's seat may be the one
  a group started without an account is keeping for its future owner, and in
  a group nobody owns yet nobody could put them back; their way out is the
  owner's to give.
- **Anybody else's row** is removal, and stays the owner's: 403 `noPermission`.

An archived group refuses it like any other write, with 409 `groupArchived`.

Activity records it as the removal it is — `participant.removed` — with the
person who left as its own actor: `actorParticipantId` equals `entityId`. That
is the line to word as "Grace left the group" rather than "Grace removed
Grace". The action is a database enum, and a kind of its own would have needed
a migration.

### Reading the activity log

`GET /api/groups/:groupId/activity` serves the events **as they were written**:
one row per event, and no folding. The web feed folds a change of type into one
line and fills in what a row never recorded; a client wording the events itself
should do the same from these rows. It also tells small edits in a row as one
line that opens; which ones is `components/activity/runs.ts`, and no edit that
moved an amount, the type, who paid or the split is among them.

- **A change of type** is two rows, a `settlement.created` and an
  `expense.deleted` (or the reverse) in one transaction. The deletion carries
  `replacedBy`, the id of the entry that took its place, which is what pairs
  them. Rows within one transaction keep the order they were written in; rows
  written before that was true share one instant, and rows of an older change of
  type have no `replacedBy`. A change taken back is a pair too: an
  `expense.restored` and a `settlement.deleted` that names it, or the reverse.
- **`expense.*`** events carry `direction` (`"in"` is an income). `expense.updated`
  carries `changed`, the fields that moved (`description`, `amount`, `direction`,
  `date`, `category`, `payers`, `split`, `notes`, `receipts`) and never their
  values, and `before`: `description`, `amount` and `currency` as they were.
- **`settlement.*`** events carry `from` and `to`, the two participant ids. An
  edit that moved the figure carries `before` (`amount`, `currency`). Rows from
  before this lack `from` and `to` on everything but `settlement.created`.
- **`group.updated`** carries `changed` (`name`, `description`, `timezone`,
  `icon`) and, for a rename, `previousName`. `group.archived` with
  `archived: false` is the group coming _out_ of the archive.
- **`participant.updated`** carries `previousName` when it was a rename.
- **`participant.merged`** has the merge as its `entityId`.
- **`group.copied`** has a null `entityId`: the copy is another group, and its
  id is not this one's to give.
- **`actorLabel`** is what the group called the actor when the row was written.
  Older rows may have their account's name instead, so prefer the
  name of `actorParticipantId` where the row has one.
- **`recurring.updated`** with `paused` carries the template's `description`;
  `recurring.generated` carries `amount`, `currency` and `direction`.

All of these are additive, and every one can be missing from an older row.

Every row also carries `undoableUntil`, null on all but the line of a merge the
reader agreed to: until then, `POST …/merges/:entityId` with
`{"answer": "undo"}` puts both places back.

And how its entry stands **now**, whatever has happened to it since:
`restorable` is true on the one deletion of it that this reader can still take
back, and `openable` on every row about an expense or a repayment that has not
been deleted.

**`?via=assistant`** narrows the history to what AI assistants did
([ai-agents.md](ai-agents.md)). The narrowing is in the query, so `limit`
counts the rows that are served and an assistant's change is found however many
of people's own are newer. It is why `restorable` and `openable` are here: on a
narrowed page, somebody putting a deleted entry back is a row that is not
there. Any other value serves the whole history. `hasAssistant`, beside
`activity`, says whether narrowing would find anything at all, narrowed or not:
where it is false, draw no filter.

### Creating an entry exactly once

`POST /api/groups/:groupId/expenses`, `POST /api/groups/:groupId/settlements`
and `POST /api/groups/:groupId/recurring` accept an **`Idempotency-Key`**
header, and any client that retries writes should send one. A client that loses
its connection mid-request cannot tell "never arrived" from "arrived, and the
answer was lost on the way back";
without a key, retrying the second case writes a second entry and the group's
balances are quietly wrong. For a repayment that means a debt paid twice and
the debtor left in credit.

- The value is a **UUID**, minted per entry, fixed before the first attempt and
  reused for every retry of that same entry. A malformed header is ignored
  rather than refused — a write landing once beats a 400 the client will retry
  forever — so a client that sends something else gets no protection at all.
- The key is recorded in the same transaction as the entry, so the two cannot
  disagree. A replay answers **201 with the `expenseId` (or `settlementId`, or
  the series' `id`) the first call created** — the same answer, not a new
  entry. The route does not
  distinguish the two cases in its status, because no caller needs it to: the
  only question a queue has is whether the server has the entry, and 201 says
  it does either way.
- A key is spent for good, deletion included. A replay arriving after the entry
  was deleted returns that id and leaves the deletion standing.
- Scope is per group, so two devices may mint the same value without one
  group's write being mistaken for another's.
- Expenses, repayments and recurring expenses share one set of keys. A
  key spent on one kind and
  sent again with the other writes nothing and fails with a 500, rather than
  answering with an id of the wrong kind — mint a fresh key per entry,
  whatever kind it is.

Only these three creates take a key. The browser's own offline queue uses the
expenses route rather than the Server Action the form calls when it is online,
because an action is addressed by an id that changes on every build and a
queued entry has to survive a deploy — see [offline entry](offline.md).
Repayments are not queued offline, but the web form sends its key to the
action all the same.

### Editing without overwriting somebody else

An edit replaces the whole entry, so two people with the same expense open
used to race without knowing it: the second save put back everything the first
had just corrected. The two single-entry reads now say which version of the
entry they returned, and the two PATCHes can be told to apply only to that
version.

- `GET /api/groups/:groupId/expenses/:expenseId` and
  `GET /api/groups/:groupId/settlements/:settlementId` answer with an **`ETag`**
  header and the same token as `version` in the body. Treat it as opaque: it is
  compared exactly, character for character, and it changes on every edit.
- Send it back on the PATCH as **`If-Match: "<version>"`**. If nobody has
  changed the entry since, the edit lands and the answer is
  `{"ok": true, "version": "…"}` with the new version as the `ETag`, so a second
  edit needs no fresh read.
- If somebody has, nothing is written and the answer is **409**:

  ```json
  { "error": "Somebody else changed this entry…", "code": "editConflict" }
  ```

  Fetch the entry again, show the person what it says now, and let them decide
  whether their change still stands. Keep what they typed until they have — the
  web form does. Merging the two edits is not something the server can do for
  you: two corrections to one amount have no right answer to pick.

The header is **optional**, and without it nothing has changed: the edit
applies whatever has happened since, which is what a client built before this
existed still gets. `*` means the same as no header. A weak tag (`W/"…"`) is
accepted as its strong self, because a proxy that compresses responses — nginx
does, by default — weakens the ETag on the way out. Anything that is not a
version this server issued is kept, not ignored, and so fails with 409: a
precondition a client asked for is never quietly dropped.

The status is 409 rather than the 412 RFC 9110 gives a failed `If-Match`, so
that it reads as the refusal it is — somebody else got there first — and so the
`code` is the thing a client branches on. A deleted entry is still 404, as
before, whether or not the header was sent.

### Parsing a sentence

`POST /api/parse` turns a line of text into the three fields an entry starts
from. It is the dictate button's own parser, exposed rather than reimplemented —
a second copy in a second language is how the two ends start disagreeing about
what a sentence says, and that is not hypothetical: the parser was rewritten
twice in the days after it shipped, and each rewrite fixed a figure nobody said
landing in a field nobody was watching.

```json
{ "text": "24.50 francs Coop", "fallbackCurrency": "CHF" }
```

```json
{
  "amountText": "24.50",
  "currency": "CHF",
  "description": "Coop",
  "amountMinor": "2450"
}
```

`amountText` is major units, as spoken, ready for a field a person reads.
**`amountMinor` is the same figure in the units every write here takes**, and it
exists so that a caller with no ISO 4217 table can compose this route with the
expenses route without inventing currency arithmetic — "multiply by a hundred"
is right for most of the world and wrong for the yen and the dinar. It is null
where the conversion cannot be made honestly: no amount, no currency to convert
against, or more decimals than the currency has. `amountText` survives all
three.

There is no error case. Text holding no amount comes back as a description with
`amountText` empty, which is the parser's graceful failure rather than a
refusal — a caller treating that as one throws away the half that worked.

`fallbackCurrency` is what an amount is denominated in when the sentence names
nothing, and the empty string is the honest answer for a caller that has not
picked a group yet. The route is deliberately not group-scoped, on
`/api/rates`' argument: it reads no data and writes none, so there is no group
to be a member of. The only access rule is that the caller be somebody.

A worked example, from dictation to a filed expense, is in
[Shortcuts](shortcuts.md).

## Invitation links

Two link shapes exist, both minted by the endpoints in _Writes_ above, both
carrying the token as the **last path segment** — never in the query string,
where it would reach a referrer.

| Shape             | What the token identifies             | Minted by                                                          |
| ----------------- | ------------------------------------- | ------------------------------------------------------------------ |
| `/join/<token>`   | one named participant of one group    | `POST /api/groups/:groupId/participants/:participantId/invitation` |
| `/join/g/<token>` | the group, with nobody identified yet | `POST /api/groups/:groupId/join-link`                              |

The token is 32 random bytes base64url-encoded — 43 characters of
`[A-Za-z0-9_-]` — and `isWellFormedToken` accepts 40 to 64 of them. What is
matched on redemption is its SHA-256 hash, so no comparison ever needs the
token back; a sealed copy is kept beside the hash purely so the owner can be
shown the link again, and `GET /api/groups/:groupId/join-link` opens it. Where
that copy is missing — a link minted before the column existed, or sealed under
an `AUTH_SECRET` that has since rotated — the answer carries the eight-character
prefix and a null `url`, which is enough to name the live link in a UI and to
offer a fresh one instead.

Every call on the group-wide link is the owner's, through `manageGroupLink`,
which the guest who started a group without an account also holds until the
group has an owner. A member or any other guest asking for it is refused with 403 `noPermission`, before
the link is looked up: who else the group is open to is not theirs to read or
to change, and the refusal does not say whether there is a link at all.

### Redeeming one

**Reading a link and taking it are different calls.** That is the one thing
about this pair that is not negotiable, and it is why the web routes cannot be
reused: `GET /join/g/<token>` in a browser _spends_ the token — it sets a cookie
and redirects — so a client that fetched the web URL to find out what a link
was would have joined by accident. The token is gone either way.

| Method | Path                 | Auth      | Effect                          |
| ------ | -------------------- | --------- | ------------------------------- |
| GET    | `/api/join/g/:token` | anonymous | describes a group-wide link     |
| POST   | `/api/join/g/:token` | required  | takes it                        |
| GET    | `/api/join/:token`   | anonymous | describes a personal invitation |
| POST   | `/api/join/:token`   | required  | takes it                        |

The two namespaces mirror the web's rather than collapsing into one
`/api/join/:token`: the tokens live in different tables (`group_join_links` and
`guest_invitations`), and the client always knows which kind it holds because
the URL it was opened with said so.

**`GET` changes nothing.** No cookie, no guest session, no `lastUsedAt`, nobody
bound to a participant. Safe to call twice, safe to call and abandon — which is
what lets a sheet say _"Join Lisbon, March?"_ before anybody agrees to it.
`src/modules/join/redeem.integration.test.ts` asserts each of those separately,
because the failure would be invisible: a preview that quietly spent the link
still looks like a working preview.

It also answers **anonymously**, on purpose. The link is the authority — the
rule the whole join flow rests on, stated in `src/modules/join/service.ts` — and
what comes back is what the web already shows any holder of one. Asking somebody
to sign in before telling them what they are being asked to join is a worse
trade than it looks: they would be making an account to read an invitation they
might decline.

A personal invitation, read by a signed-out caller:

```json
{
  "groupId": "643b5dbd-…",
  "groupName": "Lisbon, March",
  "invitedBy": "Amelie",
  "participantName": "Bruno",
  "expiresAt": "2026-09-09T20:02:14.578Z",
  "icon": "plane",
  "iconColor": "coral",
  "memberCount": 3,
  "alreadyMember": false
}
```

Both routes answer the same nine fields. There is no envelope and no other key
— what a client cannot find here it will not find at runtime either:

| Field             | Type              | Null?   | Notes                                                                     |
| ----------------- | ----------------- | ------- | ------------------------------------------------------------------------- |
| `groupId`         | string (UUID)     | never   | Bare UUID, no prefix                                                      |
| `groupName`       | string            | never   |                                                                           |
| `icon`            | string            | **yes** | A slug from the list below, or `null` when nobody chose one               |
| `iconColor`       | string            | **yes** | An accent _name_ from the list below — never a hex value                  |
| `memberCount`     | number (integer)  | never   | Participants not removed, including the reader if they are one            |
| `invitedBy`       | string            | **yes** | Who minted the link; `null` when that account is gone                     |
| `participantName` | string            | **yes** | The seat a personal invitation holds; always `null` for a group-wide link |
| `expiresAt`       | string (ISO 8601) | **yes** | `null` means the link never expires — the default over this API           |
| `alreadyMember`   | boolean           | never   | Whether the _caller_ is in the group; always `false` when signed out      |

`icon` is one of exactly fifteen slugs, and `iconColor` one of exactly five,
both from `src/modules/groups/icons.ts`, which is the single source of truth for
the picker, the tile and the Zod schemas alike:

```
icon       plane luggage house tent car cart coffee meal party gift
           music sport bike heart star
iconColor  coral emerald amber plum blue
```

Accents are **named rather than stored as colour values**, so the palette can be
retuned without rewriting rows — a client maps the name to its own colour. Note
that the database checks only the _shape_ of a slug (`^[a-z][a-z0-9-]{0,31}$`),
deliberately, so that adding an icon is not a migration; the write schemas
enforce membership. A client should therefore treat an unrecognised slug as "no
icon" rather than as an error. An empty string is never returned: both fields
are normalised to `null` on write.

**`POST` takes the link and needs an account** — 401 otherwise, checked before
the token is resolved, so a signed-out caller cannot use it to probe whether a
link is live. It answers `200` with two fields, neither ever null:

```json
{
  "groupId": "643b5dbd-…",
  "participantId": "aaeeacb3-…"
}
```

`participantId` is the seat the caller now holds — the one they claimed, the one
the invitation named, or the one just created for them.

It is **idempotent**: an account already in the group gets the same body from the
same call rather than a conflict, so a double tap is not a failure. No new seat
is created the second time.

`POST /api/join/g/:token` accepts an optional body carrying the fork the web
offers on `/join/start`:

| Field           | Effect                                             |
| --------------- | -------------------------------------------------- |
| `participantId` | claim that unclaimed seat, keeping its history     |
| `displayName`   | join as somebody new under this name               |
| _(omitted)_     | join as somebody new under the name on the account |

`POST /api/join/:token` takes no body — the token names the seat.

#### The group has no claimable-member list yet

`GET /api/join/g/:token` does **not** return the names a joiner could claim, so
without a `participantId` the joiner always becomes a **new** participant. In a
group whose members were all typed in before anybody signed up — which is the
ordinary way a group is built — that strands their existing expenses on the
namesake they were supposed to become.

The fork is already there in `POST`, so a client that knows a `participantId` by
some other route can claim correctly today. What is missing is the list to
choose from. The web gets it from `listClaimableMembers` in
`src/modules/join/service.ts` (unclaimed, not removed, not the seat a group
nobody owns yet keeps for its creator, with their balances), and
exposing it here would be an additive `claimableMembers` array on the `GET` —
absent for personal invitations, where the seat is already decided.

Redeeming needs no **verified email**: verification is enforced at sign-in
(`signInWithPassword` refuses an unverified account when SMTP is configured), so
anything holding a session has already cleared it.

Both paths are rate-limited by client IP under the same buckets the web uses —
`joinRedeem` for the group link (40 per 10 minutes), `guestRedeem` for
invitations (20 per 10 minutes) — because an opaque token reachable
unauthenticated is a guessing surface the minting routes are not. The limiter
runs _before_ the token is resolved, so a burst against a dead link is limited
too, and the 429 carries `Retry-After` in seconds.

#### What comes back when it will not open

Refusals carry a sentence **and** a stable `code`:

```json
{
  "error": "This link has expired. Ask somebody in the group for a fresh one.",
  "code": "expired"
}
```

Unlike the rest of this API, that sentence is **translated** into the caller's
language, negotiated from the locale cookie or `Accept-Language`. These are the
only responses here a reader sees rather than a developer — the app puts them
straight into the sheet — so the rule in `src/lib/server-errors.ts` about the
mobile API answering in English does not reach them. The `code` is what a client
should branch on, and what lets the app show its own strings later.

These seven codes are the whole vocabulary — `src/app/api/join/refusals.ts` can
emit nothing else:

| `code`         | HTTP | When                                                                                                    | Routes                 |
| -------------- | ---- | ------------------------------------------------------------------------------------------------------- | ---------------------- |
| `invalid`      | 404  | Malformed token, one nobody minted, or one whose group was **deleted** (its links cascade away with it) | both, `GET` and `POST` |
| `expired`      | 410  | Past its `expiresAt`                                                                                    | both, `GET` and `POST` |
| `revoked`      | 410  | Revoked, replaced by a newer link, group **archived**, or the invitation's participant was **removed**  | both, `GET` and `POST` |
| `taken`        | 409  | The seat is held by another account — see below                                                         | **`POST` only**        |
| `authRequired` | 401  | No session. Answered before the token is read, so it never spends one                                   | **`POST` only**        |
| `rateLimited`  | 429  | Bucket exhausted; carries `Retry-After` in seconds                                                      | both, `GET` and `POST` |
| `unavailable`  | 500  | A fault on this side; logged (less any query values), reported anonymously                              | both, `GET` and `POST` |

The split a client needs: **404 and 410 mean the link is dead** and only a new
one helps; **409** means this account cannot have that particular seat, but the
link is fine; **401** means sign in and retry the same link; **429 and 500** mean
try again.

**`taken` is the one to route back rather than out.** It is what a client gets
when the seat it asked for was claimed between reading the link and taking it —
the race one link in a group chat makes reachable — and the link itself is still
good, so the right response is to send the reader back to pick another name, not
to a dead-link screen. It arrives in two situations, distinguished by the
sentence rather than the code:

- `POST /api/join/g/:token` with a `participantId` somebody else got to first.
  Without a `participantId` this cannot happen: a brand-new seat races with
  nobody.
- `POST /api/join/:token` for an invitation another account already redeemed —
  the link was minted for somebody else. Taking a personal invitation retires
  it (see below), so after that `GET` on the same token answers `revoked` to
  everybody except the account now holding the seat, and `POST` answers
  `taken`.

Two other rows are deliberate rather than incidental. An **archived group** reads
as a revoked link because saying otherwise would confirm the group exists,
matching `resolveJoinLink`; a client cannot tell the two apart, and should not
need to. And there is **no "already spent"** — neither link is single-use. Both
stay open until revoked or expired, redemption only stamps `lastUsedAt`, and a
personal invitation mints a fresh 30-day guest session on the web every time it
is opened.

The browser routes are unchanged and still work as they always did: `GET
/join/<token>` mints a guest session and answers `303` to `/invite`, `GET
/join/g/<token>` sets the join cookie and answers `303` to `/join/start`, and
failures land on `/join/error?reason=…`.

### Expiry and revocation

Both links are **reusable** until they lapse: redemption records `lastUsedAt`
and never spends the token. A per-person link mints a fresh 30-day guest
session every time it is opened.

- `expiresInDays` is 1–365 on both mint endpoints. **Omitting it means never**
  over this API, whereas the web's own picker defaults to a week — a client
  that wants the web's behaviour has to say `7`.
- `DELETE` on either endpoint revokes immediately, and revocation is checked on
  every resolution, so it also ends joins already in flight.
- A per-person link also dies when its participant is removed from the group,
  and when an account claims its seat — by `POST /api/join/:token`, by a
  `participantId` on `POST /api/join/g/:token`, or on the web. The sessions it
  minted end with it. The account that took it still gets its seat back from
  another `POST`, so a double tap is not a failure.
- A group has **one** live join link: minting a second revokes the first in the
  same transaction, so the previously shared URL stops working.

### Universal Links

`/.well-known/apple-app-site-association` claims exactly these two shapes for
the iOS app, and excludes `/join/start` and `/join/error` — both are single
segments under `/join` that the `/join/*` claim would otherwise swallow, and
both are browser-only screens. The document is
`src/lib/apple-app-site-association.ts`, served through a rewrite because
Next's router skips dot-prefixed directories under `app/`; the claim is held to
the real URL builders by `src/lib/apple-app-site-association.test.ts`, since a
claim that drifts away from what is minted reports nothing anywhere.

## Requests to take a seat

An owner can add an account holder they already share a group with by picking them, or
ask an account to take a guest seat that is already there. Either way the seat
exists at once — entries can name it straight away — and the account it is
meant for gets a request. The seat becomes theirs only when they press
**Accept**. **Not me** leaves it a plain name in the group and tells whoever
asked. The web draws these as cards above the inbox; these routes are the same
three answers for the app. The design is
[design/people-across-groups.md](design/people-across-groups.md), and §8 and
§9 hold the rulings they follow.

| Method | Path                             | Answer                                                                   |
| ------ | -------------------------------- | ------------------------------------------------------------------------ |
| GET    | `/api/seat-requests`             | `{requests: [...]}`, newest first; an empty list when nothing is waiting |
| POST   | `/api/seat-requests/:id/accept`  | `{groupId, groupName, entryCount}`                                       |
| POST   | `/api/seat-requests/:id/decline` | `{groupName, inviterName}`                                               |
| DELETE | `/api/seat-requests/:id/decline` | `{ok: true}` — the Undo for Not me                                       |

A request in the list:

```json
{
  "id": "6b1f2d4e-9a3c-4e5f-8b7a-0c1d2e3f4a5b",
  "groupName": "Ski trip",
  "seatName": "Blaise",
  "inviterName": "Ada",
  "inviterHue": 212,
  "createdAt": "2026-12-14T09:12:44.000Z"
}
```

`id` is the request's own id and what the three writes name; it is not an
account id. `inviterName` is null once the account that asked has been
deleted — show a word like "Someone" in its place, as the web does.
`inviterHue` is the hue of that person's avatar on every other screen, worked
out on the server from their account so the account id never has to travel.

Three rules, and each is the web's:

- **Only the account the request names can see it or answer it.** The list is
  the signed-in account's own. Every write looks the request up _with_ that
  account in the query, so an id belonging to somebody else finds nothing —
  and is answered exactly as an id that was never minted. Sending a request is
  not a way to answer it: the owner who asked gets the same refusal.
- **No money before Accept.** The list carries the group's name, the seat's
  name, who asked and when — no amounts, no balance, no currency, and not the
  group's id: being asked into a group is not being in it. A request can reach
  the wrong account, and a group's balances are not a stranger's to read.
  Accept answers with the group's id, now the caller's to open, and
  `entryCount`, how many entries already name the seat; the figures are on the
  group's own screens.
- **No other person's account id in any answer.** The inviter is a name and a
  hue, in the list and in Not me's answer alike.

**Refused to every API key**, at any scope: a request is a way into a group,
answered on the account's own press. These routes read the session the app
signed in with and do not look at `Authorization` at all, so a key alone is a 401. A guest has no account to be asked and gets the same 401.

**Reading clears.** Listing also deletes the caller's `invitation.received`
notifications whose request has gone by any road — withdrawn, the seat
removed, a personal link made over it — exactly as opening the web inbox does.
An answered request takes its own notification with it.

**Undo, and how long to offer it.** `DELETE …/decline` puts the request back
and deletes the inviter's `invitation.declined` notice, provided nothing has
moved since: the seat still nobody's, the group open, no newer request made for
the seat. The web offers it for eight seconds. The notice is pushed by the
sweep two minutes after it is written, so an Undo inside that window means the
inviter never hears of it; offer it for about as long as the web does.

### When it will not answer

| Status | `code`        | When                                                                                                              |
| ------ | ------------- | ----------------------------------------------------------------------------------------------------------------- |
| 410    | `requestGone` | The request is not waiting for this account: answered already, withdrawn, made for somebody else, or never minted |
| 404    | —             | The path's id is not a UUID. Answered before any lookup, as on every other route                                  |
| 401    | —             | Nobody is signed in, a guest, or only an API key                                                                  |

The body of the 410 is `{error, code}`, the English sentence beside the code;
branch on the code. On a 410, take the card away and read the list again.
`requestGone` is one answer for four facts on purpose: telling "made for
somebody else" from "never minted" would let an account probe for requests
that are not its own. It is a 410 rather than a 404 because a 404 with no
`code` is what tells the app a _group_ is out of reach, and a stale card is no
reason to drop one.

The table is `REQUEST_STATUS` in `src/app/api/mobile.ts`.
`src/app/api/mobile.test.ts` reads `src/modules/join/requests.ts` for every
code it throws and fails until each has a status there, so a new refusal
cannot reach the app as an anonymous 500.

## API keys

A key is what you give a piece of software instead of your account. It is
minted on **Settings → Security**, shown once, and sent as an ordinary bearer
header:

```
Authorization: Bearer blc_kZ8s…
```

If you are here to wire up a phone rather than to write a client,
[Shortcuts](shortcuts.md) is this same key as a recipe: three calls, from a
dictated sentence to a filed expense.

Everything else about the request is unchanged: same paths, same JSON, same
statuses. A key authenticates _as its owner_ and can never do more than they
could — it only ever does less.

### What a key looks like

`blc_` followed by 43 characters of base64url — 32 random bytes, like every
other opaque token in Balancia. Only its SHA-256 hash is stored, so a database
dump yields a list of keys and no way to use one, and the value cannot be shown
again after the sheet that minted it.

The prefix is the one thing that is different from a session or a join token,
which are both bare base64url and indistinguishable from each other. A key is
pasted into other people's software — a crontab, a Shortcut, a `.env` file that
ends up in a repository — so it has to be greppable in a log and recognisable
to a secret scanner **before** it leaks rather than after. `blc_` plus the
following eight characters is also what the settings list shows, which is
enough to match a row against a key found in a script without revealing either.

### Scope, and the group pin

| Choice        | Effect                                                              |
| ------------- | ------------------------------------------------------------------- |
| `read`        | `GET` only. A `POST`, `PATCH`, `PUT` or `DELETE` is 403.            |
| `write`       | Reads and writes.                                                   |
| _(no group)_  | Every group the owner is in.                                        |
| _(one group)_ | That group only. Any other group id is 404, as if it did not exist. |

Two axes and no more. Anything finer would be a second permission system beside
the group roles in `src/lib/security/authorization.ts`, and a key cannot widen
those in any case: what it may do is the intersection of its scope with what
its owner could already do.

The pin is spent in `authorizeGroup`, beside the identical rule that keeps a
guest to one group — before any record is fetched, so a pinned key cannot be
used to discover which group ids exist. A pinned key on a route that names _no_
group (`GET /api/groups`, the notification inbox) is refused rather than
silently widened, because there would be nothing to check the pin against.

**`/api/rates` and `/api/parse` are the exception**, and are open to a pinned
key. Neither names a group and neither reads a row: a published reference rate
is nobody's data, and a parse is a regular expression over a sentence the
caller supplied. There is nothing for a pin to widen to, and the pair is
exactly what a share-sheet Shortcut reaches for on its way to writing an
entry — refusing them would leave a pinned key able to file an expense and
unable to work out what the sentence said or what the rate was.

### What no key may reach, at any scope

`src/modules/api-tokens/scope.ts` names every route under `src/app/api/` and
says whether a key may authenticate there. It is an **allowlist**: a route
added later is refused until somebody writes it in, and a unit test walks the
directory and fails the build while the table and the filesystem disagree.

| Refused                                    | Why                                                                    |
| ------------------------------------------ | ---------------------------------------------------------------------- |
| `/api/auth/*`                              | Signing in, registering, passkeys, Apple. The account's front door.    |
| `/api/profile/*`                           | Name, address, avatar, payout details. The account itself.             |
| `/api/push/*`                              | Somebody's phones. Not a script's business.                            |
| `/api/join/*`, `…/join-link`               | Handing out a standing way into a group.                               |
| `/api/groups/:id/participants/*`           | Who is in a group, and their invitations.                              |
| `/api/seat-requests/*`                     | A request to take a seat, answered on the account's own press.         |
| `…/known-people`, `…/merge`, `/api/merges` | Asking people in, and deciding that two places are one person.         |
| `/api/assistants/*`, `/api/backup/*`       | What else may read the account's groups, and where they are copied.    |
| `/api/deleted-groups/*`                    | The groups the account deleted, held for it alone.                     |
| `DELETE /api/groups/:id`                   | Taking the group and everybody's history with it.                      |
| `GET /api/groups/:id/export`               | The whole financial history in one request — see below.                |
| `…/versions/*`                             | The same history as it stood on another day.                           |
| `DELETE …/attachments/:id`                 | A receipt, with no undo and nobody to ask first.                       |
| `GET /api/groups/:id/live`                 | A connection an open page holds. Read `/activity` instead.             |
| `…/expenses/:id/comments`                  | What people say to each other. A key would say it in its owner's name. |

The first ten are the account and the door: a key is a narrower thing than the
account that minted it, so it must not be able to reach back and change who can
get in — to the account or to a group.

**Export is withheld for a different reason**, and it is the same sentence
guests are held to in `GUEST_PERMISSIONS`. It is not about secrecy: a `read`
key can already page through every expense in the group. It is that a bearer
credential may be forwarded, and a one-request download of a group's entire
financial history is a sharper tool in the wrong hands than the same data read
a page at a time. Read `/api/groups/:id/transactions` instead, which pages.

**One open route answers a key with less.** `GET /api/groups/:id/settle-up`
gives a key every transfer and an empty `payoutHints`: the IBANs and payment
codes of the people its owner owes are for the owner, on a screen, and not for
a script. The debt that unlocks a hint is also one a key can write for itself
— an expense "paid by them, split on me" is one request. The route reads
`viaApiToken` off the actor, which `apiActor` sets and nothing else does.

Routes a key may never reach do not read the `Authorization` header at all —
those handlers still resolve a cookie and are simply blind to it. That is a
stronger guarantee than a check they could stop performing: there is no branch
to get wrong. The refusal is live rather than structural for a method that shares
a file with reachable ones, such as `DELETE /api/groups/:id`, and on the newer
routes, which say 403 to a key before they look at a cookie (`refuseKeys`).

### Where else a key opens a door

A key is also accepted at `/mcp`, Balancia's Model Context Protocol endpoint —
the same `Authorization: Bearer blc_…` header, with the same scope and the same
pin — for the AI assistants that take a header and cannot do the sign-in. See
[AI assistants](ai-agents.md). The assistants that _can_ sign in are not given a
key: they are given an OAuth access token that expires after an hour, which
opens `/mcp` and **nothing in this document**. A route here that is handed one
answers `401`, as it does for any bearer value it does not recognise.

### Which credential answered

A request carries a key or a cookie, never both:

- **No `Authorization` header** — the cookie is resolved, exactly as before.
  Nothing about the existing API changes for a client that never sends one.
- **`Authorization: Bearer …`** — the key is the credential. If it is
  gibberish, revoked, or belongs to a disabled account, the request is **401**;
  it is never quietly downgraded to whatever session cookie happened to ride
  along on the same request. A bare `Bearer` with no value is the same 401.
- **Another scheme** (a `Basic` header some proxy added) is not a bearer
  attempt and is ignored.

A key is resolved **only in `src/app/api/**`**, by `apiActor` in
`src/app/api/mobile.ts`. `getCurrentActor()` knows nothing about keys, so no
Server Component and no Server Action can be reached with one — which is also
why minting and revoking are Server Actions: a key cannot mint a key, cannot
revoke one, and cannot list the others an account holds. There is no check
enforcing that; there is no path.

### Refusals

| Status | When                                                                       |
| ------ | -------------------------------------------------------------------------- |
| 401    | Unknown, revoked, malformed, or the owner's account is disabled.           |
| 403    | The key will not do: read-only on a write, pinned where no group is named. |
| 404    | A pinned key on another group — indistinguishable from "no such group".    |
| 429    | The key's own rate bucket: 600 requests per 10 minutes, keyed by key.      |

A key's 403 is **not** answered 404 either. The 404 rule exists so
group ids cannot be probed, and nothing is being probed here: the caller
already holds the key and is being told a fact about the key itself, which they
need in order to mint a better one.

The rate limit is keyed by the key rather than by address, so a tablet and a
cron job on one home connection do not spend each other's allowance, and a key
used from a rotating address cannot escape its own.

### Expiry

There isn't any. A key works until it is revoked — by hand, or by its owner
resetting their password or confirming a new email address, both of which
revoke every key the account holds. Those two are how an owner takes an account
back, and a key is exactly what a session held for a few minutes by somebody
else could have minted.

A default expiry sounds prudent and is not: a key that silently stops working
is a wall tablet that goes blank on a Tuesday and a cron job nobody notices
died, and the failure lands months after anyone remembers minting it.
`lastUsedAt` is the honest version of the same instinct — the settings list
prints it, "never used" is what a key that was pasted somewhere wrong says
about itself, and revoking is one tap.

### Managing keys

There is no HTTP route for this, on purpose (see _Which credential answered_).
Keys are minted and revoked on **Settings → Security**, beside the passkeys.
Revoking takes effect on the next request and cannot be undone: the secret was
never stored, so there is nothing to put back — mint another instead.

## CSRF

`src/proxy.ts` rejects cross-origin non-GET requests _when an `Origin` header
is present and does not match the host_. Native URL-loading stacks send no
`Origin`, so they pass; browsers send one, so the cookie still cannot be
ridden cross-site. Do not add an `Origin` header to a native client.
