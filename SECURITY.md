# Security policy

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately through
[GitHub's private vulnerability reporting](https://github.com/sebitr/balancia/security/advisories/new).
Do not include vulnerability details in an issue or Discussion.

Please include:

- What the issue is and what an attacker could achieve with it
- Steps to reproduce, or a proof of concept
- The version or commit you tested
- Anything relevant about the configuration (storage driver, reverse proxy, …)

What to expect:

|                                         |                                                                        |
| --------------------------------------- | ---------------------------------------------------------------------- |
| Acknowledgement                         | Within 3 working days                                                  |
| Initial assessment                      | Within 7 days                                                          |
| Fix for a confirmed high-severity issue | As quickly as we can, with a coordinated release                       |
| Credit                                  | Offered in the advisory and release notes, unless you prefer otherwise |

This is a volunteer-maintained project with no bug bounty. We will still take
your report seriously and act on it.

## Supported versions

Security fixes land on the latest release. There are no long-term support
branches; upgrading is the supported path.

## What is in scope

Anything that lets someone:

- Read or modify financial data in a group they are not part of
- Escalate from a guest to a member, or from a member to an owner
- Bypass authentication, or forge a session or an invitation
- Read a receipt they are not authorized to read
- Inject SQL, execute code, or perform stored XSS
- Break the integrity of recorded amounts

## What is out of scope

- **Anything requiring an already-compromised server**, database or admin
  account. If an attacker can read your database, they have your data; that is
  not a separate vulnerability.
- **Denial of service through raw volume.** Balancia is a self-hosted
  application; capacity is the operator's problem.
- **Missing hardening headers with no demonstrated impact.** Tell us anyway,
  but as an issue, not an advisory.
- **Deliberate behaviour**, in particular:
  - **Anyone holding a guest invitation link can act as that participant.**
    That is the feature. The UI states it plainly when the link is created, and
    the link can be revoked and regenerated at any time.
  - Members can edit and delete each other's expenses. Groups are built on
    mutual trust; the append-only activity log is the accountability mechanism.
  - **An AI assistant a person has connected acts with the authority they gave
    it, and can be steered by text in a group.** It reads descriptions, notes
    and names that other members typed, and a language model cannot reliably
    tell data from instruction. Balancia limits what a connected assistant can
    reach and can do (see _AI assistants_ below) and tells the model to treat
    that text as data, but an assistant that follows an instruction hidden in
    an expense description, within what its owner allowed it, is not a
    vulnerability in Balancia. One that does something its owner did **not**
    allow — writes on a read-only connection, reads a group it was not pinned
    to, reaches anything an API key cannot — is. That includes a connection
    that may write to every group being steered to copy one group's text into
    another's. Where the assistant's app can show a question, Balancia asks the
    person before each change, in its own words; where it cannot, the answer is
    to pin the connection or leave it read only, as
    [AI assistants](docs/ai-agents.md) says. A change written after the person
    declined, or under a confirmation given for a different change, by another
    connection or a second time, is a vulnerability.
  - **A guest who owes someone sees how to pay them** — the IBAN or handle and
    the payment code — and a guest can create that debt by recording an
    expense "paid by X, split on me". Guests keep this so that a group whose
    people are not all on the app can still pay each other. What a guest does
    not get is described under _Guest access_ below.
- Reports from automated scanners with no proof of exploitability.

---

## The security model

Understanding these choices makes it easier to spot a genuine deviation.

### Authentication

Implemented in this repository — there is no third-party auth service.

- **Passwords** are hashed with **scrypt** (Node's standard library) at N=2¹⁷,
  r=8, p=1: roughly 128 MB of memory per hash, which is what makes an offline
  attack on a stolen database impractical. The stored format records its own
  parameters so they can be raised later without invalidating existing hashes.
- **Sign-in is constant-time with respect to account existence.** When no
  account matches, a dummy hash is verified anyway, and the error message is
  identical to a wrong password. This is deliberate: the alternative turns the
  login form into an account-enumeration oracle.
- **Sessions** are 256-bit random tokens in `HttpOnly`, `SameSite=Lax` cookies,
  `Secure` whenever the public URL is HTTPS. **Only the SHA-256 hash is
  stored**, so a database leak yields no usable sessions. There is no
  signed-payload cookie whose secret could be stolen to mint arbitrary sessions.
- **Opening an email confirmation link changes nothing, except in the browser
  that registered, and signs in only that browser.** Registration leaves a
  short-lived `HttpOnly` cookie, sealed under a key derived from
  `AUTH_SECRET` and scoped to `/verify-email`, naming the password it set; the
  link confirms the address and starts a session at once only where that is
  still the account's password. Anywhere else it leads to a page that asks for
  that password, under the sign-in form's rate limits. A wrong one changes
  nothing and leaves the link usable. So proving an address never leaves in
  place a password the person proving it did not choose: an address nobody has
  proved can be registered again by anybody who types it, and the inbox alone
  does not say which attempt was its owner's. Somebody without the password
  uses a reset, which proves the address and replaces it.
- **A change of email address is asked about too**, with a button, except in a
  browser signed in to the account that wants to move. Both pages show the
  address and nothing the account's creator wrote, load nothing from any other
  host, and never have the token in their own address. A link is only a URL and
  an address only something somebody typed, and mail scanners open every link
  they are sent.
- **Passkeys (WebAuthn)** use `@simplewebauthn/server` for the protocol —
  CBOR/COSE parsing and signature verification are not things to hand-roll.
  Balancia owns the state machine around it: challenges are server-issued,
  stored, single-use and expire in five minutes; origin and relying-party ID
  come from validated configuration; the signature counter is checked and a
  counter that fails to advance is refused as a possible cloned authenticator.
  Where the passkey is the only credential — a passkey signup, and any sign-in
  to an account with no password — the authenticator must have verified its
  holder with a PIN, fingerprint or face. Beside a password, a key that only
  proves somebody touched it is still accepted.
- **Recovery takes the account back, not only the password.** A password reset
  and a confirmed change of email address both end every session, revoke every
  API key and connected AI assistant, spend every link and code already mailed,
  forget every device push was turned on for, and hold every cloud backup until
  the owner turns it on again. Both leave the account's passkeys, its linked Apple
  or single sign-on accounts and its payout details in place: they are the owner's own in the ordinary
  case, and each can be removed from Settings. Changing a password while signed
  in ends every other session, every connected AI assistant and any email change
  still waiting for its link, and leaves API keys, backups, push, passkeys and
  those links alone.
- **Linking Apple is good only while the session that began it is.** The
  callback cannot be sent the session cookie, so who is linking travels in a
  signed one. The signature covers when it expires, ten minutes on, and which
  session asked, and the callback refuses it once that session has ended.
- **Single sign-on trusts the operator's provider for exactly two things:**
  that a subject is the person signing in, and, when it says
  `email_verified: true`, that the address is theirs. The second is what lets a
  sign-in claim an existing account, and only where this instance verified the
  address too; a provider that marks addresses people typed themselves as
  verified can be used to take those accounts. The ID token's signature
  (RSA or elliptic curve, from the provider's published keys), issuer,
  audience, expiry and nonce are checked, the code exchange uses PKCE, and the
  browser's state travels in a signed cookie that lives ten minutes. Linking
  also needs the session that began it to still be the one in the browser.
- **The first proof of an address removes everything from before it.** A
  passkey signup takes its address on trust, so an account can exist, with
  credentials, before anybody has shown they read its inbox. The first reset
  link, sign-in code or confirmation link that proves the address removes every
  passkey, linked outside account, API key, pending email change and session the account
  held until then, with its cloud backups and their key, its push devices and
  its payout details; a sign-in code also drops a password set before the proof.
  Whoever proves the inbox starts with only what the proof handed them.
- **A signup takes over only an account nobody has got into.** Registering by
  password or by code writes the account before its address is proved, so a
  second attempt at the same address continues the first, with its own name and
  password. That stops for good at the first session: the account records it
  once, in `users.first_session_at`, and the record outlives the session. An
  administrator's account and a disabled one are never taken over, entered or
  not. An administrator who has not proved the address yet can ask for the
  sign-up code again: it goes to the inbox on the account and nothing on the
  account changes. Any other signup at the address is told it is already registered; where
  mail is configured, a sign-in code or a password reset opens the account for
  whoever reads the inbox.

### Rate limiting

A fixed-window limiter backed by PostgreSQL stands in front of every door that
costs something to knock on. What a limit is keyed on matters as much as its
number, because a limit keyed only on the caller is one an attacker with many
addresses never reaches:

- **Password sign-in is counted twice**: per client (10 per 5 minutes) and per
  address typed (20 per hour), so guessing at one account cannot be spread
  across a botnet. The second is spent for every address, registered or not,
  before any account is looked up, so the refusal comes on the same attempt and
  in the same words either way. A stranger can spend it and close the password
  door on somebody for up to an hour; codes, passkeys and Apple are counted
  separately, so spending this one does not lock the account.
- **Changing a password** is limited per account (10 per hour), so a stolen
  session cannot guess the current one at leisure.
- **Reset links and sign-in codes** are limited per client and per recipient
  inbox (3 per hour). Past the inbox's share the request is answered exactly as
  one that went out, and nothing is issued, so the newest link or code already
  in that inbox stays the live one. The token and the mail are only made after
  the response has gone, so an account's trip to the mail server does not make
  its answer slower than an unknown address's.
- **Registration** is limited per client, per recipient and across the
  instance; **six-digit codes** per address; **API keys** per key; **AI
  assistants** per connection, with the token endpoint per application, their
  registration per address and across the instance, and the fetching of a
  client metadata document per requesting address.
- **The client address** is read from the right of `X-Forwarded-For`, counting
  back `TRUSTED_PROXY_HOPS` proxies; everything left of that is the caller's to
  invent. An IPv6 client is counted by its /64, because a subscriber holds at
  least that many addresses and would otherwise take a fresh allowance per
  request, and `::ffff:a.b.c.d` counts as the IPv4 address it is. Sessions and
  logs keep the full address.

### Guest access

- Invitation tokens carry **256 bits** of CSPRNG entropy.
- **Only a SHA-256 hash is stored.** The raw token is shown once and never
  again — not in the database, not in logs, not in activity metadata.
- Redemption exchanges the invitation for a **separate** guest session token and
  immediately **303-redirects to a URL without the token**, so it never lands in
  browser history, referrer headers or proxy logs.
- Redemption is rate limited per IP.
- A guest session is pinned to **one participant in one group**. Passing a
  different group ID cannot widen it; it fails.
- **One browser can hold several guest sessions, one per group**, each from
  its own link: the cookie carries a short list (at most 10) rather than a
  single token. A request acts as the one session for the group it names and
  is pinned exactly as above; a request for a group the browser holds no
  session for is refused. Opening a second link for the same group replaces
  the first; past the cap, the group opened longest ago is dropped from the
  browser, and its link and seat are untouched.
- **Signing in claims no guest seat.** It shows the account every seat the
  browser holds — group, seat name, balance per currency, number of expenses
  — ticked by default, and links only those ticked when the account's owner
  presses Confirm. A seat left unticked stays on the browser as a guest seat.
  Confirm posts only which groups were ticked: the server reads the seats
  from the browser's own guest cookie again and re-resolves every session,
  so a group the browser holds no live session for (forged, revoked,
  expired) claims nothing. A seat in a group the account is already in is
  shown disabled with the reason and is never merged. On an instance that
  confirms addresses first, the checklist appears at the first sign-in on the
  browser holding the seats, never on another device. The list carries the
  reader's own seat names and no account id.
- **An address finds a seat only once it is verified.** The same checklist
  offers, unticked, a guest seat whose stored address equals the account's
  address (trimmed, case-insensitive) when `users.email_verified_at` is set —
  which a password account on an instance without SMTP never is, so there it
  offers nothing. A seat with an account, a removed seat, a seat in an archived
  group, the seat an ownerless group keeps for its creator, a group where the
  account already has a place, and a group with two seats carrying the address
  are never offered. Confirm posts group ids only; for each, verification, the
  address and the seat are read again and locked in the transaction that links,
  so a change since the list was drawn links nothing. The browser is sent
  neither the seat id nor any account id.
- **An owner can ask, never link.** "Link to an account" on a guest seat is
  owner-only (`manageInvitations`) and sends a request to an account picked
  from people the owner shares an open group with, by an opaque handle. The
  account is never guessed from the seat's name or address. The request is
  answered by id, from the asked account's own session, with that account in
  the lookup; another account, a made-up id, and a request into a group where
  the account already has another place are refused. The request shows no
  balance before Accept. The seat's personal link and sessions stay live
  until Accept, which retires them in the transaction that links.
- **Two places become one only with the account holder's say-so, proven by
  the device.** Merging a guest place into the account's own place in a group
  (`src/modules/groups/merge.ts`) is started by the account holder from a
  browser whose guest cookie holds a live session for that very place — the
  server re-resolves the cookie and refuses anything else, whatever the
  request claims — or by an owner (`removeParticipants`), in which case the
  account holder still has to accept. When the two places were in one
  expense, recurring expense or repayment, an owner confirms as well. Two
  places that both have an account are refused on the server. The merge runs
  in one transaction that computes every place's balance per currency before
  and after with the app's own balance code and rolls back if any other
  place's figure moved. The guest place's links and sessions are revoked in
  that transaction. Undo is open for 30 days to the account holder and the
  confirming owner only, and is refused once anything the merge rewrote has
  been edited. Nothing a merge sends a reader carries another person's
  account id.
- Removing a group from a browser takes its session out of the cookie; it is
  not revoked, so the toast's Undo can put it back within a minute, and the
  link still opens the group anywhere.
- Guests can do everything financial and nothing administrative: no managing
  people, links, settings, ownership or deletion, and no import.
- **One seat has two exceptions, and only while nobody owns the group.** A
  group started without an account keeps its creator's seat for its future
  owner. Until an owner exists, that seat may add and rename people without an
  account, and read, replace or revoke the group's own link. It may not remove
  anybody, issue or see a personal link, or reach the settings, and it neither
  sees nor sets an email address. No other guest gains anything, and both end
  the moment the group has an owner. So whoever holds that seat's session can
  let people into the group, as they could take ownership of it by making an
  account.
- A guest is sent **no email address and no account id** for anybody in the
  group — not the owner's sign-in address, not one typed for a person without
  an account — on the web or over the API. They learn whether each person has
  an account, and nothing that identifies it.

### Payout details

How somebody wants to be paid back belongs to their account, not to a group. A
guest has no account, so theirs belongs to the one place their link opens.

- It is read only by people the group's balances say owe them money, guests
  included — see _What is out of scope_ above. There is no way to ask for a
  named person's details.
- **Leaving a group ends it.** Nobody there is shown the details of somebody who
  has left, even if an old entry is edited so that they are owed money again.
- What such a reader gets is the detail to pay into and its payment code. A
  postal address is never sent as a field; the Swiss QR-bill carries the
  creditor's address inside its payload, because the standard requires it.
- **A guest's details are written only through their own guest session**, for
  their own place. The server takes the place from the session and never from
  the request. An owner or a member cannot read or write them, except by owing
  the guest money. The owner is told that a guest has saved some, because
  ending that guest's access deletes them.
- **Whoever holds a guest link can change where that guest's money goes.** It
  follows from a link acting as its participant. So every change writes a line
  in the group's Activity saying that the details changed and who did it, in
  the same transaction, and never what they are.
- **A guest's details last as long as the place is theirs.** Revoking the link,
  removing the guest, merging the place into another and claiming it with an
  account all delete them in the same transaction. Replacing the link keeps
  them.
- **An account's details are written by that account and nobody else.** Claiming
  a guest's place copies nothing into it, whichever way the claim is made:
  anybody holding the link may have written what was there.
- **API keys read none of it**, at any scope. The settle-up route answers a key
  with the transfers and an empty list of payout hints.
- A PayPal detail must be a `paypal.me` or `paypal.com` link, and only such a
  link is ever drawn as the "Open PayPal" button.
- Revoking a link, regenerating it, or removing the participant kills every
  session derived from it immediately.
- **Claiming a seat with an account retires its links**, however the claim
  happens — from the guest's own browser, from the app with the personal
  link, by picking the name from the group-wide link, by the account's
  verified address, or by accepting a request. Everything standing on the
  seat goes in the claim's own transaction: the personal link, a request
  asking somebody to take the seat, and every guest session. A refused claim
  retires nothing, and links to other seats and the group-wide link are not
  touched. A claim is refused if the seat was removed or the link revoked
  while it was under way. A seat with an account on it never opens as a
  guest: redemption and every session check refuse it, whatever the link row
  says. Closing the account retires whatever still stands on its seats before
  they become nobody's again. The group-wide link does not let a guest take a
  name that already has a personal link.
- **A group started without an account belongs to its creator's seat.** It
  has no owner until somebody claims a seat, and only a claim of the seat it
  was started from makes an owner; anybody else joins as a member. The
  group-wide link does not offer that seat to anybody while the group has no
  owner.
- **Closing an account does not delete a group a guest is still using.** A
  participant holding a live link counts as somebody left in the group, so
  the group is kept, with no owner, rather than deleted with its expenses.

### AI assistants

Balancia is an MCP server and the OAuth server that signs assistants in (see
[AI assistants](docs/ai-agents.md)). An assistant is a bearer credential held by
software its owner does not run, so it is held to what an API key is held to,
and the sign-in is built to the current MCP and OAuth security guidance.

- **A signed-in person allows each assistant, once, on a screen of Balancia's
  own** — read only or read and write, every group or one. It cannot be given
  more than it asked for, is listed in Settings → AI assistants, and ends
  at once when disconnected, and also when the password is changed or reset,
  the email address changes, the account is disabled or its pinned group is
  deleted. The
  screen starts on read only, a form that does not name write gets read, and any
  code issued but not yet exchanged is deleted when the account is taken back.
- **It acts as the person and cannot exceed them.** Every tool call goes through
  the same `authorizeGroup` and permission checks as the web app. A pinned
  connection answers another group exactly as it answers one that does not
  exist. The tools that look across groups — the search, where the account
  stands with a person, and completing a group's name in a prompt — list the
  groups for the pinned one alone and filter to it again, and the search also
  authorizes each group it reads.
- **A person across groups is matched by account, never by name.** Where the
  account stands with somebody is read from the seats held by that person's
  account (`participants.userId`); the words an assistant passes only find which
  seat is meant, and a name that fits seats of two accounts, or an account and a
  guest, is refused with every candidate. Guests without an account are left
  out, since nothing says two of their seats are one person. No account id or
  email is returned.
- **Receipts are described, never handed over.** An expense lists its receipts'
  file names (cut like any member-typed text), types and sizes, never their
  contents, storage keys or an address that opens them.
- **It can never** change the account, add or remove people, create invitations
  or join links, export or delete a group, or read anybody's payout details or
  email address — the API-key allowlist in `src/modules/api-tokens/scope.ts`,
  applied to every tool. Its tokens open `/mcp` and nothing else.
- **PKCE (S256) on every authorization**; exact `redirect_uri` matching (a local
  application's port may vary, per RFC 8252); a request with an unregistered
  address never redirects — it ends on a page that says so. Codes are single
  use, five minutes, bound to the client and address that asked, and a second
  use ends the grant they made.
- **Tokens are hashed at rest, short-lived and rotating.** Access tokens last an
  hour. A refresh token works once; presenting _any_ replaced one more than ten
  seconds after it was replaced is treated as theft and ends the connection. Every
  replaced token is remembered until it would have lapsed, because remembering
  only the latest is defeated by refreshing twice.
- **The consent form is sealed** (HMAC, bound to the account that saw it, ten
  minutes), so editing it in the browser cannot change where a code is sent. The
  decision is answered with a page and not a redirect, because the site's
  `form-action 'self'` policy would otherwise stop Chromium following it.
- **Registration is open to anybody, and grants nothing.** It is rate limited
  per address, the table keeps only the newest registrations nobody has allowed
  (so a flood cannot lock real people out), the name it gives is sanitised and
  shown with the address the answer goes to and a statement that Balancia has
  not checked it, and registrations nobody allowed are swept after a week.
- **An application may instead name itself by an HTTPS address** (a Client ID
  Metadata Document, which MCP clients prefer), and Balancia fetches the JSON
  there — the one request it makes to an address a stranger chose. The address
  must be `https`, canonical, on a domain name rather than an IP literal, on the
  default port, with a path and no query, fragment or credentials. The name is
  resolved and every address it answers with is judged as numbers: private,
  loopback, link-local, CGNAT, multicast, unspecified, the IPv4 forms of those
  carried in IPv6, and cloud metadata services are refused. The judging is the
  socket's own lookup, so the address connected to is the address checked and a
  rebinding name has no second answer to give. No redirects, five seconds, five
  kilobytes counted as they arrive, JSON only, no cookies or credentials sent.
  Fetches are rate limited per requesting address and cached (the document's
  `Cache-Control` between one minute and six hours, in a bounded in-memory
  cache); failures and invalid documents are never cached. The document's
  `client_id` must equal its address exactly, its redirect addresses pass the
  registration rules, and a document that asks for a client secret or any token
  endpoint method other than `none` is refused. The guard is
  `src/lib/security/outbound-guard.ts`, shared with cloud backup.
- **A request Balancia cannot use is shown to the person, not redirected.** An
  unregistered or mismatched address never redirects anywhere, and neither does a
  malformed request to a registered one: with open registration that address is a
  stranger's claim, and redirecting to it by itself would make Balancia an open
  redirector.
- **One call per request at `/mcp`, and a body is counted as it is read.**
  Batches are refused, so the rate limit counts what it says. A body announcing
  no length is cut off at the cap rather than buffered and measured afterwards,
  here and on every OAuth endpoint, and no event stream is ever held open
  (`subscriptions/listen` shares one pool between every caller on an instance).
- **Writes are guarded, metered and reversible.** Deleting is a soft delete with
  a restore; an entry identical to one written in the last ten minutes is
  refused once. Refusing batches does not stop two such calls arriving together
  on separate requests, so the check and the write run under a non-blocking
  PostgreSQL advisory lock keyed on exactly what the check compares, and the
  second call is refused rather than both written. The lock is held on a small
  pool of its own, so a burst of writes cannot exhaust the connections the
  writes need. A connection may make a hundred changes an hour,
  because each one tells the other members of a group; write tools are
  annotated so clients can ask first. Settling a group up records the group's
  own plan — who pays whom and how much are computed by the server, never taken
  from the assistant — in one transaction, after reading the plan again under a
  lock on the group and currency and refusing if it moved. It counts as one
  change: once written there is nothing left to settle, so it cannot be repeated
  into a flood, and its size is bounded by the group.
- **The person confirms each change, where the client can ask.** On the
  2026-07-28 revision, a client that declares form elicitation is answered
  `input_required` before an expense is added or changed, a repayment recorded,
  a group settled up (one question listing every repayment) or an entry
  deleted, with a question the server builds from what it resolved —
  group, amount and currency, payers, sharers, date, and every member-typed name
  or note in quotation marks. Only a call that carries the person's accept and a
  `requestState` for that exact change writes. The state is HMAC-sealed under a
  key derived from `AUTH_SECRET`, bound to the credential and account, five
  minutes long, and holds a digest of the resolved change; it is claimed in the
  database as the write proceeds, so it works once. It authorizes nothing: the
  second call is resolved and permission-checked again, and a change that no
  longer matches is asked about afresh. For a deleted entry or a removed
  receipt the digest includes the entry's version: a yes given before an edit
  is refused, and the version is compared again under the lock the change is
  written with. Which clients show such a question varies. A client that cannot be asked — every 2025-era client, since the server
  keeps no session to send a request on — writes as it did before, relying on the
  client's own approval prompt. Decided on 2026-12-14 to leave that unchanged
  for now, because no shipping client is yet confirmed to send form elicitation
  and refusing would stop writing for nearly everyone; it is to be revisited
  (`confirmationRoute` in `src/app/mcp/confirm.ts`).
- **Nothing a stranger typed is repeated at length, and a change says where it
  went.** Names of groups and people are cut to sixty characters when an error
  quotes them, the list of groups returns a count of members rather than their
  names, a repayment's note is cut to two hundred characters in a list, and every
  result that is about a group names it, and names the people involved by id.
- **A name that could mean two things is refused, even beside an exact
  match.** A group's name is refused, for a read as for a change, when another
  group's name contains it ("Lisbon" beside "Lisbon trip 2026"), because anybody
  can call their group anything and be a member of yours by invitation — and a
  read is where an assistant learns the id it then writes with. A member's name
  is refused when it is also the first name or start of another's ("Ben" beside
  "Ben Carter"), because anybody with a join link picks their own name. Every
  candidate is listed with its id; an id resolves directly, and one that is not
  a member's is refused rather than read as a name.
- **An unequal split cannot give a person nothing or less.** The engine accepts a
  negative exact amount for a receipt's discount; a model has no such receipt,
  and one written by an injected instruction would leave a co-member owing a
  sum nobody agreed.
- **A name on the consent screen is a claim, and one is checked.** An
  application that calls itself Claude or ChatGPT — spelled with a Cyrillic
  letter or a digit for one of its own included — while sending the answer
  somewhere that is not that vendor's own address, or whose metadata document is
  published on a host that is not that vendor's, is told so, in red, above the
  buttons. For a metadata-document client the screen names the host it checked
  and still calls the name a claim; when the answer goes to an app on the
  person's own computer it says the check proves little, since any local
  program could present the same document.
- **Views drawn by an assistant's app are sandboxed, and member text in them
  stays text.** The two MCP Apps views (`src/app/mcp/apps/`) are fixed HTML
  documents served as `ui://` resources through the same gate as a tool call;
  the entry card only to a credential that may write. The host frames them
  under a policy built from what the resource declares, and they declare no
  origin, so a view may not fetch, connect, load anything or frame anything.
  Each document carries a stricter policy of its own as well, which forbids
  everything but the one inline script and one inline style it ships, named
  by their SHA-256 — no `'unsafe-inline'`. A view draws only from the tool result
  the host hands it, believes a message only from the window that framed it,
  and sets every name, description and note with `textContent`; no `innerHTML`
  exists in either script, a test fails if one appears, and another runs the
  shipped script against names like `<img src=x onerror=…>` and checks that
  they come out as those characters and nothing runs. So even text that did
  become markup could not run a script or load an image. A view's one way to
  act is the Undo on the entry card: it asks the host to call
  `balancia_delete_entry` for that entry, only when the host says it proxies
  tool calls, and that call reaches the server as any other — scope, permission
  checks and the person's confirmation included. The view holds no credential.
  What it tells the model afterwards names ids, never member-typed text.
- **It can be switched off** with `AGENT_ACCESS=false`, which makes every route
  answer `404`.

### Cloud backup

An owner can have the groups they own copied, on a schedule, to a cloud account
of their own. The whole design is one promise — neither this server nor the
cloud can read what is written — and these are the parts of it that hold it up.
The long form, and what it does not protect against, is
[docs/cloud-backup.md](docs/cloud-backup.md).

- **The private half of the recovery key never reaches the server.** The browser
  makes it and shows it once; the server stores the public half and refuses to
  store anything else. There is no reset. Lose the key and the backups are
  unreadable to everyone.
- **A backup is `age`-encrypted before it leaves the worker**, so a stolen cloud
  password, a leaked bucket or a copy of this server's database yields
  ciphertext. The format is the standard one; a file opens with the `age`
  command and no Balancia.
- **A provider's credentials are sealed** with AES-256-GCM under a key derived
  from `AUTH_SECRET`, never returned to a browser, and scrubbed from every error
  and log line. What a storage server answers is not passed on either: an owner
  sees a code and at most an HTTP status, and the server's own words, scrubbed,
  go to the operator's log. Google, Dropbox and OneDrive are asked for the narrowest access
  each offers (only the files Balancia creates, or its own app folder). Rotating
  `AUTH_SECRET` makes them unreadable, which reads as "reconnect". Those three
  need an app (a client ID and secret), and an owner may bring their own: it is
  sealed with the connection it was made for, travels across the provider's
  sign-in in a sealed cookie that is burned on use, and is posted once and never
  put in an address or returned. A server that registers one app for everybody
  puts its secret in the environment instead, and then every connection made
  through that button shares its fate (docs/cloud-backup.md).
- **`rclone` is run with a built environment**: it never sees `AUTH_SECRET` or
  the database URL, passwords are never in its arguments, and nothing it is
  given is written outside a scratch directory removed after the call.
- **The address an owner types is the one outbound destination a person chooses
  here.** It is resolved and refused if it lands on a private or link-local
  address, unless the operator has set `BACKUP_ALLOW_PRIVATE_ENDPOINTS`. The
  platform metadata address is refused regardless. A name that changes its answer
  between the check and the connection (DNS rebinding) is not caught, and the
  setting should stay off on an instance whose accounts are not trusted.
- **Retention deletes files in somebody's cloud, so it is narrow**: only names
  Balancia itself wrote, never the newest N, never a receipt.
- **API keys reach none of it** (`/api/backup/*` is `account` in
  `src/modules/api-tokens/scope.ts`).

### Earlier versions of groups

Unlike a cloud backup, these are kept by this server and readable by it. What
it keeps, and for how long, is a claim about code, so here it is plainly:

- **What**: a group's export as it stood at the end of a day it changed —
  entries, splits, repayments, recurring expenses, balances, names, and the
  description of each receipt (never its contents). **Every e-mail address is
  removed** before the version is written. No account ids beyond those the
  export already carries for its own places are added; a copy finds who to ask
  from today's members, never from the version.
- **How long**: the newest of each of the last 30 days and of each of the last
  12 months, in the group's own timezone, and the newest whatever its age.
  Nothing is kept for longer, and there is no yearly tier. A group that is
  deleted keeps them for 30 days more at most — see the next point — and
  otherwise loses them in the same statement (`ON DELETE CASCADE`).
- **A deleted group, for 30 days**: when an owner deletes a group that has
  versions, and versions are being kept, the versions are moved in the same
  transaction onto a `deleted_groups` row — with one more taken as the group
  goes — and held for 30 days, so the owner can restore it as a new group from
  Settings → Data → Deleted groups. Everything else of the group is deleted at
  once, **receipt files included**. Only the account that deleted it can see
  it: not the group's other members, not a guest, not an API key or assistant,
  and not an administrator through any screen. The row holds the name, the
  timezone, the deleting account and that account's own place in the group,
  nothing about anybody else. After 30 days the maintenance sweep deletes it
  and its versions; screens stop offering it at the moment it expires, even
  before the sweep runs. With the administrator's switch off, or for a group
  with no version yet, nothing is held and deletion is final, as the
  confirmation then says. A group deleted because its last account closed is
  never held, and closing an account deletes every group it holds here
  (`ON DELETE CASCADE` on the account).
- **Where**: the `group_snapshots` table, gzipped JSON. So a database dump
  carries them, and anyone who can read the database can read them. They are
  not encrypted at rest beyond whatever the database's storage is.
- **Who**: members and owners can read a version of their group; guests cannot,
  as they cannot export it. Only an owner can make a copy. API keys and AI
  assistants reach none of it.
- **Off**: an instance administrator can stop new versions under
  Administration. What is already kept stays readable and is pruned by the same
  tiers until only the newest of each group is left; an operator who wants them
  gone at once deletes the rows (`DELETE FROM group_snapshots`).

### Authorization

Every group-scoped read and mutation goes through one function,
`authorizeGroup`. Two rules make insecure direct object references hard to
write:

1. **Authorization runs before the record is fetched**, never after.
2. **Repository queries are scoped by the verified group ID**, so an ID from
   another group resolves to nothing rather than to someone else's data.

"Not a member" and "does not exist" both produce a 404. Membership is not
something an outsider should be able to probe for.

A refusal given to a member — an owner-only action, an archived group, a
person removed from it — says what it is instead, on the mobile API with its
own status and `code`. It is only reachable once the membership check has
passed, so it tells nobody anything they could not already read.

A group page and the layout around it both authorize, and within one server
render the second is answered from the first rather than with another query.
Nothing remembered outlives that render: the one that follows a Server Action
— removing someone, say — asks afresh, and Server Actions and API routes
themselves ask on every call. `authorizeGroup` itself remembers nothing.

### Uploads

- MIME type is determined by **sniffing the file's magic bytes**, never the
  filename or the client's `Content-Type`.
- Only JPEG, PNG, WebP, GIF, HEIC and PDF are accepted. **SVG is refused on
  purpose** — it is a script-capable XML document.
- Object keys are **server-generated random hex**; nothing user-controlled
  reaches a filesystem or bucket path, and the storage driver additionally
  refuses any key that escapes its root.
- Downloads are authorized per request and served with
  `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff`, a
  `default-src 'none'; sandbox` CSP and `Cache-Control: private, no-store`.
- There is no publicly served uploads directory.
- **Photographs lose their metadata before they leave the device.** JPEG, WebP
  and HEIC receipts are redrawn in the browser — orientation applied, long
  edge capped at 2560 px — so the EXIF block, and the GPS position a phone
  writes into it, never reaches the server or the other members of the group.
  PNG, GIF and PDF are sent as they are. A browser that cannot decode the
  format (HEIC outside Safari) sends the original, and so does a client of the
  API that uploads directly: the server stores what it is given.
- The size limit is enforced on the bytes that arrive, not the declared
  `Content-Length`, so a chunked upload is held to it too. One group keeps at
  most 2 GiB of receipts in 5,000 files, whoever uploads them — guest links
  included.
- A receipt's file is removed when its row is: on deletion, when the worker
  sweeps uploads never attached to an expense, and when its group is deleted,
  directly or with the last account that could open it. When the storage
  refuses one receipt's delete, the row is kept and the next sweep tries
  again; when it refuses a deleted group's, the count is logged.
- Exporting a group's whole history is rate limited per person and group.

### Transport and headers

- Strict CSP with a per-request nonce; no `unsafe-inline` scripts in production.
- `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: strict-origin-when-cross-origin`, a restrictive
  `Permissions-Policy`, `Cross-Origin-Opener-Policy: same-origin`, and HSTS in
  production.
- Cross-origin state-changing requests are rejected by origin check, on top of
  Next.js's own Server Action origin validation and `SameSite` cookies.

### Money integrity

Not conventionally "security", but it is what the application is for:

- Amounts are integer minor units in `bigint`. No float ever touches money.
- Allocations are checked to sum exactly to the total; a mismatch is refused.
- The balance engine asserts that all balances sum to zero and **refuses to
  display figures** if that is ever violated.
- Financial writes and their activity events commit in the same transaction.
- Exchange rates are frozen per expense; history is never silently
  recalculated.
- Merging two places adds their shares together and refuses, rolling
  everything back, if any other place's balance would move in any currency.

### Privacy

- No telemetry, no analytics, no error reporting, no update check. Balancia
  contacts no external service at runtime, except the ones somebody has asked
  it to: the cloud account an owner connected for their [backups](docs/cloud-backup.md),
  and the opt-in services an operator has configured.
- Imported files are parsed in-process and never sent anywhere.
- Logs redact secrets, tokens, passwords and connection strings by key,
  wherever they sit in a logged object.
- A failed database statement is logged with its error class, SQLSTATE,
  statement text and stack frames, and never with the values bound to it:
  Drizzle's parameter list, PostgreSQL's `detail`, and any database message
  that can quote a value are dropped before the line is written. That holds for
  errors the application logs and for those Next.js prints itself after one
  escapes a page. It does not reach a value the code writes into a log message
  of its own; a rule test refuses the commonest way of doing that, logging an
  error's `.message` or `.stack` in place of the error.
- Activity metadata is validated against a deny-list of secret-ish keys and
  refuses to store anything that looks like a token.

---

## What operators should do

- **Serve over HTTPS.** Passkeys will not work otherwise, and Balancia refuses
  to start with a non-localhost HTTP `APP_URL`.
- **Make sure your proxy sets `X-Forwarded-For`.** Without it, rate limiting
  sees every request as one client.
- **Keep the published ports on `127.0.0.1`**, which is what `compose.yaml`
  does unless told otherwise. A client that reaches the app's port directly
  skips the proxy and writes its own `X-Forwarded-For`; a database on the
  network has only its password in front of it.
- **Set `TRUSTED_PROXY_HOPS` to the number of proxies in front of Balancia**,
  and no higher. Each hop too many lets a client write its own address into
  the header and take a fresh allowance on every limit that counts clients.
- **Back up `.env`** along with the database and receipts. It holds the only
  copy of `AUTH_SECRET` and `POSTGRES_PASSWORD`.
- **Keep `ALLOW_REGISTRATION=false`** on a private instance.
- **Do not raise `AUTH_RATE_LIMIT_MAX`** on a public deployment.
- **Update regularly**; run `pnpm audit:prod` if you build your own images.
- **Check where a pulled image came from.** Published images are attested by
  the GitHub Actions workflow that built them, after CI passed on the same
  commit:
  `gh attestation verify oci://docker.io/sebitro/balancia:<tag> -R sebitr/balancia`.
