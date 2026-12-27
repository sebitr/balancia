# Settling up

Balancia never moves money. It works out who owes whom, and then tries to make
handing the money over as close to one tap as the payee's own payment scheme
allows.

This document is about that last part: what the settle-up screen can offer for
each way of being paid, why the list is shorter than the method catalogue, and
which standards are implemented.

## Three ways to hand somebody a payment

A payment scheme will accept an instruction in one of three shapes, and which
ones it accepts is entirely the scheme's business.

| Transport         | What it is                                       | Who can build one                                                            |
| ----------------- | ------------------------------------------------ | ---------------------------------------------------------------------------- |
| **A link**        | A URL that opens the payment app on the payment  | Only where the provider publishes a format a third party can construct       |
| **A code**        | A QR payload the payer's app scans               | Wherever the scheme's own standard can be assembled from a stored detail     |
| **A copied text** | The same payload, pasted instead of photographed | Wherever the payload is a single readable line — Pix, SPAYD, the Polish code |

The screen offers whichever of the three a method can honestly support, and
copying the raw detail — an IBAN, a handle — wherever it can support none.

The rule everything here follows: **an instruction that cannot be built
correctly is not built at all.** A button that resolves to nothing, or a code
carrying a figure in the wrong currency, is worse than the absence of either.

## Payment codes

Six standards, chosen by what is being paid into rather than by preference. A
Swiss banking app reads the QR-bill and not the Girocode; a Czech one reads
SPAYD; a Brazilian one reads a BR Code.

| Standard              | Built for                     | Carries      | Source                                          |
| --------------------- | ----------------------------- | ------------ | ----------------------------------------------- |
| **Swiss QR-bill**     | A `CH`/`LI` account           | CHF, EUR     | Swiss Implementation Guidelines QR-bill         |
| **EPC QR (Girocode)** | Any other SEPA account        | **EUR only** | EPC069-12 v3.1                                  |
| **SPAYD**             | A `CZ` account paid in koruny | CZK          | Short Payment Descriptor v1.0                   |
| **ZBP 2D code**       | A `PL` account paid in złoty  | PLN          | Związek Banków Polskich recommendation          |
| **Pix BR Code**       | A Pix key                     | BRL          | BCB _Manual de Padrões para Iniciação do Pix_   |
| **Swish**             | A Swedish mobile number       | SEK          | Guide Swish QR code design specification v1.7.2 |

### Why there are four besides the two SEPA ones

EPC069-12 defines its amount element as euros. That single line left every
non-euro country inside SEPA with a bank transfer and no code — Poland,
Czechia, Sweden, Denmark, Hungary, Romania — however ordinary the payment. The
national standards are not completeness for its own sake; they are the only way
those payments get a code at all.

Pix and Swish close a second gap. Both were already offered as ways to be paid
and produced nothing but a string to retype, because the feature had been built
around links and neither scheme publishes one a payer can construct. Both
publish something better: Pix a BR Code, Swish four semicolon-separated fields.

The EMV® QRCPS-MPM container that Pix is built on lives in `qr/emvco.ts`
separately from Pix itself, because PayNow, PromptPay, DuitNow, QRIS and QR Ph
are the same encoding with a different domestic template. Adding one of those
is a template, not an encoder.

### The currency rule

Several of these standards settle in exactly one currency and carry no rate:
Pix is reais, Swish is kronor, the Girocode is euros, the Polish code is grosz
by definition. A code carrying `84.20` for a debt in another currency would be
correct to two decimal places and wrong by a third — the single worst thing
this feature could do. **A debt the standard cannot express gets no code**, and
the screen says which currency was the problem.

A valueless code is deliberately not offered as a consolation. The detail is
already on screen and copyable, so a code without the amount adds nothing the
row did not already have.

## Payment links

Only providers that publish a link a third party can construct, from a detail
this application already stores, checked against the provider's own
documentation.

| Provider     | Link                               | Amount                    |
| ------------ | ---------------------------------- | ------------------------- |
| **PayPal**   | `paypal.me/<user>/<amount><CUR>`   | Yes, in any currency      |
| **Venmo**    | `venmo.com/<user>?txn=pay&amount=` | Only when the debt is USD |
| **Cash App** | `cash.app/$<tag>/<amount>`         | Only when the debt is USD |
| **UPI**      | `upi://pay?pa=&pn=&am=&cu=&tn=`    | Only when the debt is INR |
| **Revolut**  | `revolut.me/<revtag>`              | No                        |
| **Monzo**    | `monzo.me/<user>`                  | No                        |
| **Wise**     | `wise.com/pay/me/<wisetag>`        | No — see below            |

PayPal is built only from a link on PayPal's own hosts — `paypal.me` or
`paypal.com`, with or without `www.` — for the reason given under
[Privacy](#privacy).

Wise documents `?amount=`, `?currency=` and `?description=` on the **business**
open link and says nothing about the personal one. None is written, because an
unverified parameter that silently did nothing would make the screen's "the
amount is already filled in" a lie. Anyone who confirms the personal link
honours them should add them and flip `carriesAmount`.

The Wise field asks for a **Wisetag**, not the email on the account. Details
saved before that change are left alone — an email is still a true answer to
"how do I pay you on Wise" — and the link builder declines to construct
anything from one rather than producing a `wise.com/pay/me/lea@example.com`
that 404s.

### A link a desktop cannot follow

`upi://` resolves to nothing in a desktop browser, so that button waits for a
browser that could plausibly have the app. But the payer is very often at a
laptop with their phone in their hand, so the same string is offered as a QR
code instead: point the camera at the screen and the payment app opens on the
device that has it.

Only where the method has no scheme code of its own. Where it does, that code
is the better artefact — it is what the payer's bank designed its scanner
around — and two codes on one row is a choice nobody should have to make.

## A reminder carries it too

All of the above lives on the settle-up screen, which is the screen the person
who owes you is precisely not looking at. A reminder is — so the way to pay
goes in the same bubble as the amount. "€148.00" and "€148.00, and here is the
Girocode" are different messages, and only the second one gets paid that
evening.

`src/modules/reminders/pay-with.ts` asks the same catalogue a narrower
question: **what survives being pasted into a chat app.** Three shapes, in the
order they are preferred.

| In the message    | From                                       | Also attached      |
| ----------------- | ------------------------------------------ | ------------------ |
| **A link**        | The https deep links — never `upi://`      | —                  |
| **A pasted code** | Pix, SPAYD, ZBP, Swish — the one-line ones | The code, as a PNG |
| **The detail**    | An IBAN, a handle, a number                | The code, as a PNG |

The scannable code goes as a **picture**, drawn onto a canvas by
`components/payouts/qr-image.ts` and handed to `navigator.share` as a file
where `canShare` says the platform will carry one. That is the whole point for
the two SEPA standards: an EPC payload is eleven newline-separated lines and a
Swiss one is thirty-odd, so the Girocode _is_ the image and never was text. A
`upi://` intent travels the same way and for the reason the settle screen
already gives — a message has no way to know whether it will be read on a phone
— so its address goes as text and its intent goes as a picture.

Two rules narrower than the screen's:

- **Only a reminder that leaves the app.** One Balancia delivers itself lands
  on a card with a Settle up button, and behind that button is the payout panel
  with the same code drawn large. The same rule already governs the group link.
- **Nothing names a figure that is not the debt.** Somebody owing in two
  currencies has no single sum, so every amount-carrying artefact is dropped
  for them and what is left names only the account.

Which method goes is the sender's, defaulting to the first they ranked; whether
it goes at all is one press, because a reminder pasted into a group chat is
read by everybody in it.

### And the way in

The same message ends with an address, and which one depends on who opens it
(`src/modules/reminders/links.ts`). The group's page is right for somebody with
an account. For somebody added by name with none, it was a sign-in form asking
for a password they never had — so their reminder carries the group's invite
link instead, which opens on "Which one of these is you?" with their name on
the list. Three conditions, all of them needed:

- **The sender may already see the link.** That is `manageInvitations`, which
  only the owner holds — the permission every screen showing the link reads it
  behind. A member's or a guest's reminders keep the group's page, and so does
  anything asked through an API key, which may never reach the join link.
- **The link still works.** Expired, revoked, in an archived group, or minted
  before its sealed copy existed: the group's page instead. A personal link is
  never an option, since only its fingerprint is kept.
- **Nothing is made for it.** Opening the reminder sheet reads the link and
  never mints, extends or replaces one.

Where the group's page is what goes, the sign-in page it lands on now says the
group is private and to ask for an invite link — without naming the group or
saying whether it exists, since it is shown for any `next=/groups/…`.

## What is deliberately absent

Not oversights. Each of these is a scheme whose payment instruction cannot be
constructed by anybody except the payee or a registered merchant.

- **Merchant-only.** TWINT paylinks resolve a registered acquirer code, and a
  Swish _Handel_ deep link carries a token minted by a server-side Merchant API
  call. Neither can be built from what a person has. (Swish's person-to-person
  code, which is a different artefact entirely, is supported.)
- **Payee-generated.** Lydia money pots, Vipps and MobilePay payment links,
  Satispay and Payconiq all mint a link or a code at the receiving end.
- **Bank-mediated or code-based.** Zelle, Bizum, BLIK, PayID and Interac happen
  inside the payer's own banking app or through a typed code.

## Privacy

A payout detail is reachable only by someone the group's own balances say owes
that person money. There is no endpoint that answers "show me their IBAN" — the
permission is structural rather than checked, and adding such an endpoint would
be the mistake. Codes are built on the server because only the server holds the
creditor's address; the payload never contains anything the payer was not
already entitled to see.

Who that someone can be:

- **A member or the owner** who owes the payee sees every method, its detail
  and its code.
- **A guest** who owes the payee sees the same. That is deliberate: a group
  whose people are not all on the app still has to pay each other, and the
  detail to pay into is the whole of what a guest needs. It has a cost the
  owner accepted: anybody on a link can record "paid by X, split on me", and
  that debt is enough to read X's details.
- **An API key** sees none of it, at any scope. The settle-up route answers a
  key with the transfers and an empty `payoutHints`.

**A guest can say how to be paid back too.** They have no settings, so the same
list is a page of the group, `/groups/:id/payouts`, reached from Settle up when
somebody owes them and from the account card on the group's page. It is kept on
their place in that one group: a guest with places in two groups writes it
twice, even one who was picked from the first group into the second, because a
personal link opens one group and nothing typed behind it should appear in
another.

Whoever has the guest's link can change these details, so each change is a line
in the group's Activity. The line says that they changed, never what they say.
They are deleted when the link is revoked, when the guest is removed, and when
the place is merged or claimed. Replacing the link keeps them. Revoking a
link asks first when there are details to lose, and only then: any other revoke
is undone by a new link. If the guest
claims the place from the browser that holds it, and the account has no payment
methods yet, they move to the account; if it has some, the account's stay as
they are.

An archived group takes no changes, so the page is not offered there. Details
are written on the web only: `/api/profile/payouts` is the account's.

The postal address is never sent as a field, to anybody. The Swiss QR-bill
cannot be built without the creditor's address, so it is inside that code —
and a banking app that scans it will show it, as the standard intends — but
nothing on the screen or in the API spells it out beside the IBAN.

A PayPal detail only ever becomes a button when it is PayPal's: `paypal.me` or
`paypal.com`, with or without `www.`. The button says "Open PayPal", and a
field that took any link let a member put that name on a look-alike page.
Saving refuses another host, and a link saved before that rule is shown as
text to copy, with no button at all.

## Verification status

Every payload in `src/modules/payouts/qr` is asserted against its
specification, and the ones with a parseable structure are read back by a
parser written from the specification rather than from the builder — the BR
Code walk in `pix.test.ts` is the clearest example. The CRC is anchored to the
published CRC-16/CCITT-FALSE check value, not to our own output.

**No code produced by this directory has been scanned by a real banking app.**
A passing test is not a bank accepting a payment. Two specific values are worth
a real-device check before anybody relies on them:

- the **Swish** amount, written as a plain decimal with a dot; the
  specification's examples show that form, but the field's tolerance for öre
  has not been confirmed against the app;
- the **Polish** code's six-digit grosz field, which stops at 9 999,99 zł — a
  larger debt is refused rather than truncated, and that ceiling has not been
  checked against a bank that reads more digits.
