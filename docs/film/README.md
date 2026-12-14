# The project film

The 52-second film at the top of the repository's README, and everything
needed to make it again. What it shows and why is in
[scenario.md](./scenario.md).

It is made by the project's own tools: Playwright records the application,
a web page draws each frame, Node writes the music, and `ffmpeg` joins them.
Nothing is edited by hand, so a change to the product is a re-run rather than
a re-shoot.

## Making it again

You need the development database container running (`balancia-dev-db`, see
[../development.md](../development.md)), `ffmpeg`, and Playwright's Chromium
(`pnpm exec playwright install chromium`).

```bash
# 1. A production build, served on its own port against its own database.
export APP_URL=http://localhost:3004
export DATABASE_URL=postgres://balancia:balancia@127.0.0.1:55432/balancia_film
export AUTH_SECRET=film-only-secret-0123456789abcdef0123456789abcdef
pnpm build
sh docs/film/reset-db.sh
rm -rf .next/standalone/.next/static .next/standalone/public
cp -r .next/static .next/standalone/.next/static
cp -r public .next/standalone/public
PORT=3004 NODE_ENV=production RUN_WORKER_IN_WEB=false AUTH_RATE_LIMIT_MAX=100000 \
  node .next/standalone/server.js &

# 2. Record the takes, in story order. Each one writes to the database, so
#    reset it before recording again.
node docs/film/record.mjs

# 3. Picture, sound, and the two together.
node docs/film/render.mjs
node docs/film/music.mjs
sh docs/film/assemble.sh
```

`reset-db.sh` drops and recreates one database, `balancia_film`, and refuses
the names the development and end-to-end databases use.

Everything generated lands in `docs/film/build/`, which is ignored. The two
files that are committed are `docs/assets/balancia-intro.mp4` and
`docs/assets/balancia-film-cover.jpg`.

## The files

| File            | What it does                                                                                                            |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `film.mjs`      | The schedule: scenes, which stretch of which take the phone shows when, the chat, the facts. Picture and sound read it. |
| `record.mjs`    | Drives the app on a phone viewport and saves each take as frames plus a list of taps and keystrokes.                    |
| `assistant.mjs` | Creates an API key through Settings and calls the instance's `/mcp` endpoint. Scene 4's answers are what comes back.    |
| `timeline.html` | The stage. `timeline.js` draws any frame from its time alone; `timeline.css` holds no transition and no animation.      |
| `render.mjs`    | Serves the stage, with the application's fonts taken from `.next/static`, and screenshots it once per frame.            |
| `music.mjs`     | Synthesises the soundtrack and places every interface sound from the same event lists the picture uses.                 |
| `assemble.sh`   | Encodes the master and the README copy, and cuts the cover.                                                             |

## Changing it

- **Wording, timing, order** — `film.mjs`, then steps 3 above. A scene must
  start on a bar line (an even second) or the cut and the downbeat part ways.
- **What the phone does** — a take in `record.mjs`. Reset the database, record,
  then look at `build/takes/<take>/take.json` for the new times before moving
  the anchors in `CLIPS`.
- **One stretch only** — `node docs/film/render.mjs --from 20 --to 32`
  re-renders those frames in place. `--stills 9,25.4` writes single frames to
  `build/stills/` for a look before committing to a full render.

## Three things that are easy to get wrong

**The phone's frames come from Chromium's screencast, and that is taken at
the window's scale, not the emulated one.** A context with
`deviceScaleFactor: 2` still records at one device pixel per point; the
browser has to be launched with `--force-device-scale-factor=2` as well, or
the phone is upscaled to twice its size and every label on it goes soft.

**The screencast sends a frame when the page changes, not on a clock.** A held
screen is one frame and a sliding sheet is sixty a second. The timeline looks
up the last frame at or before the time it wants, so do not treat the frames
as evenly spaced.

**The README copy is sized, not tuned.** GitHub accepts a video attachment up
to a limit that has been 10 MB for free accounts; `assemble.sh` aims under it.
Lengthening the film lowers its bitrate — check the result at full size before
shipping a longer cut.

## Where it is shown

- **README** — played inline from a GitHub attachment: the bare
  `https://github.com/user-attachments/assets/…` address on a line of its own.
  GitHub starts it muted. A new cut needs a new address — on the repository's
  _Draft a new release_ page, attach `docs/assets/balancia-intro.mp4` to the
  description, copy the address that appears, and leave without publishing.
- **GitHub Pages** — `https://sebitr.github.io/balancia/`, from the `gh-pages`
  branch: the master file in a plain `<video>` page, for full screen and sound.
