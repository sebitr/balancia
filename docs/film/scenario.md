# The project film: scenario

A 52-second film for the top of the README. It replaces the 29-second, 720p
slide film from #560.

## What it is for

Somebody lands on the repository knowing nothing. In under a minute they should
see what Balancia does, see the two things other expense splitters do not offer
(an AI assistant can use it; it runs on a server you control), and know where to
click: the live demo or the Docker one-liner.

## Rules it keeps

- **Everything on the phone is the real app.** The screens are recorded from a
  production build holding the Lisbon dataset `pnpm db:seed` creates, driven by
  a script. Nothing in the phone frame is drawn for the film.
- **The assistant's answers are the server's.** The chat window is a neutral
  drawing, not any vendor's interface, but the tool name, the amounts and the
  balances in it are what the instance's `/mcp` endpoint returned to those
  requests.
- **No claim the README does not make.** Every line of on-screen copy is a
  feature documented in the repository.
- **No sound is needed to follow it.** Each scene carries its point as a
  headline; GitHub plays README videos muted until somebody unmutes them.
- **The money colours keep their meaning.** Green is owed to you, red is owed by
  you, and the plum accent never paints an amount.

## Shape

1920×1080, 60 frames a second, 52 seconds. 120 beats a minute, so a bar is two
seconds and every cut lands on a bar line.

| #   | Time    | Bars | Scene              | On screen                                                                                                                                                                          | Headline                                    |
| --- | ------- | ---- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 1   | 0–6 s   | 3    | The mess           | A group chat fills with the questions every trip ends in. The bubbles collapse into the Balancia mark and its line: shared expenses, fairly balanced.                              | _Three friends · One trip · One question_   |
| 2   | 6–12 s  | 3    | Add it             | The phone: the Lisbon trip, the Add button, an amount typed, a description, the category suggested. Beside it the same three things, large enough to read at README size.          | _Add a bill in seconds._                    |
| 3   | 12–20 s | 4    | Split it           | The split sheet: equally → shares → exact → percent, with three blocks beside it that resize as the shares do. Then the bill is saved and the balance moves.                       | _Split it any way. It always adds up._      |
| 4   | 20–32 s | 6    | Ask your assistant | A chat window beside the phone. A request typed in plain words, the `balancia_add_expense` call, the answer; the expense appears in the app, marked as an assistant's.             | _Or just ask your assistant._               |
| 5   | 32–40 s | 4    | Settle up          | Two repayments clear the group. Each is recorded; the balance counts down to zero.                                                                                                 | _Two payments. All square._                 |
| 6   | 40–46 s | 3    | Yours to run       | A terminal types the bootstrap one-liner while the facts arrive: open source, no paid tier, guests join by link, encrypted cloud backup, export everything, import from Splitwise. | _Free, open source, and yours to run._      |
| 7   | 46–52 s | 3    | Where to go        | The mark, the name, the two addresses.                                                                                                                                             | _Try the live demo · Self-host with Docker_ |

## Sound

An original piece, synthesised by `music.mjs` — no sample, no licence. Electric
piano chords, a soft kick, a shaker, a bass and a plucked line that enters with
the product in scene 2, thins out under the assistant so the typing can be
heard, and resolves on the zero balance. Interface sounds (a tap, a sheet, a
sent message, a chime for the settled group) are placed from the same event
list the picture is drawn from, so they cannot drift.

## How it is made

`docs/film/` holds the source, and `docs/film/README.md` says how to run it:

1. `record.mjs` drives the app with Playwright on a phone viewport and saves
   each take as numbered frames plus a list of what was tapped and when.
2. `mcp.mjs` makes the assistant's requests against the same instance and saves
   the answers.
3. `timeline.html` draws any frame of the film from its time alone — no CSS
   transition, no clock — so `render.mjs` can ask for frames one at a time.
4. `music.mjs` writes the soundtrack; `ffmpeg` joins the two.

## Where it lives

- `docs/assets/balancia-intro.mp4` and its poster, in the repository.
- Played inline at the top of the README from a GitHub attachment, with the
  GitHub Pages player (`gh-pages`) kept as the full-screen link.
