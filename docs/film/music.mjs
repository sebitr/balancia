/**
 * Writes the film's soundtrack: build/soundtrack.wav.
 *
 *   node docs/film/music.mjs
 *
 * Everything heard is computed here — no sample, no loop, no licence. The
 * piece is in D major at 120 beats a minute, so a bar is two seconds and the
 * scenes in film.mjs, which all start on a bar line, start on a downbeat.
 *
 * The interface sounds are placed from the same lists the picture is drawn
 * from: `phoneEvents` for the taps and keys of the recorded takes,
 * `filmSounds` for bubbles, cuts and messages. Move a scene and its sounds
 * move with it.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BPM, CLIPS, DURATION, filmSounds, phoneEvents } from "./film.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BUILD = path.join(HERE, "build");
const RATE = 48_000;
const LENGTH = Math.round(DURATION * RATE);
const BEAT = 60 / BPM;
const BAR = BEAT * 4;
const TAU = Math.PI * 2;

/* ── Buses ─────────────────────────────────────────────────────────────── */

const bus = () => ({
  l: new Float32Array(LENGTH),
  r: new Float32Array(LENGTH),
});
const ducked = bus(); // chords, pad, bass: pushed down a little by each kick
const dry = bus(); // drums and anything that should not duck
const wet = bus(); // what is sent to the reverb
const echo = bus(); // what is sent to the delay
const effects = bus(); // interface sounds

// The same piece every time it is run.
let seed = 0x2f6e2b1;
function random() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const noise = () => random() * 2 - 1;
const hz = (midi) => 440 * 2 ** ((midi - 69) / 12);

/**
 * Add a sound to buses. `voice(t)` returns the sample at `t` seconds into
 * the sound; `pan` runs from -1 to 1; `sends` is `[[bus, level], …]`.
 */
function play(
  at,
  length,
  voice,
  { gain = 1, pan = 0, sends = [[dry, 1]] } = {},
) {
  const from = Math.round(at * RATE);
  const count = Math.round(length * RATE);
  const left = Math.cos(((pan + 1) * Math.PI) / 4) * gain;
  const right = Math.sin(((pan + 1) * Math.PI) / 4) * gain;
  for (let i = 0; i < count; i += 1) {
    const index = from + i;
    if (index < 0) continue;
    if (index >= LENGTH) break;
    const sample = voice(i / RATE);
    for (const [target, level] of sends) {
      target.l[index] += sample * left * level;
      target.r[index] += sample * right * level;
    }
  }
}

/** Fade the last few milliseconds so a cut-off note does not click. */
const tail = (t, length, release = 0.03) =>
  t > length - release ? Math.max(0, (length - t) / release) : 1;
const attack = (t, time = 0.004) => Math.min(1, t / time);

/* ── Instruments ───────────────────────────────────────────────────────── */

/** An electric piano: two-operator FM with a short bright tine on top. */
function keys(at, midi, length, gain, pan = 0) {
  const f = hz(midi);
  play(
    at,
    length,
    (t) => {
      const index = 1.9 * Math.exp(-t * 7) + 0.25;
      const body = Math.sin(TAU * f * t + index * Math.sin(TAU * f * t));
      const tine = Math.sin(TAU * f * 4 * t) * Math.exp(-t * 22) * 0.18;
      return (
        (body + tine) * Math.exp(-t * 2.6) * attack(t) * tail(t, length, 0.08)
      );
    },
    {
      gain,
      pan,
      sends: [
        [ducked, 1],
        [wet, 0.35],
      ],
    },
  );
}

/** A soft pad: a few harmonics, two voices a hair apart, slow to arrive. */
function pad(at, midi, length, gain, pan = 0) {
  const f = hz(midi);
  const detune = [0.997, 1.003];
  play(
    at,
    length,
    (t) => {
      let sample = 0;
      for (const d of detune) {
        for (let n = 1; n <= 5; n += 1) {
          sample += Math.sin(TAU * f * d * n * t + n) / n ** 1.9;
        }
      }
      const envelope = Math.min(1, t / 0.5) * Math.min(1, (length - t) / 0.6);
      return sample * 0.4 * Math.max(0, envelope);
    },
    {
      gain,
      pan,
      sends: [
        [ducked, 1],
        [wet, 0.6],
      ],
    },
  );
}

function bass(at, midi, length, gain) {
  const f = hz(midi);
  play(
    at,
    length,
    (t) => {
      const tone = Math.sin(
        TAU * f * t + 0.7 * Math.exp(-t * 9) * Math.sin(TAU * f * 2 * t),
      );
      return (
        tone * Math.exp(-t * 2.2) * attack(t, 0.006) * tail(t, length, 0.05)
      );
    },
    { gain, sends: [[ducked, 1]] },
  );
}

/** A plucked line: bright for an instant, then nearly a sine. */
function pluck(at, midi, gain, pan = 0) {
  const f = hz(midi);
  play(
    at,
    0.5,
    (t) => {
      const index = 2.6 * Math.exp(-t * 30);
      const tone = Math.sin(TAU * f * t + index * Math.sin(TAU * f * 2 * t));
      return tone * Math.exp(-t * 9) * attack(t, 0.002);
    },
    {
      gain,
      pan,
      sends: [
        [dry, 1],
        [echo, 0.55],
        [wet, 0.3],
      ],
    },
  );
}

/** A small bell, for the melody and for the sounds of things going right. */
function bell(at, midi, length, gain, pan = 0, target = dry) {
  const f = hz(midi);
  play(
    at,
    length,
    (t) => {
      const partials =
        Math.sin(TAU * f * t) +
        0.42 * Math.sin(TAU * f * 2 * t) * Math.exp(-t * 6) +
        0.22 * Math.sin(TAU * f * 3.01 * t) * Math.exp(-t * 11) +
        0.1 * Math.sin(TAU * f * 5.4 * t) * Math.exp(-t * 20);
      return (
        partials * Math.exp(-t * 4.2) * attack(t, 0.003) * tail(t, length, 0.1)
      );
    },
    {
      gain,
      pan,
      sends: [
        [target, 1],
        [wet, 0.5],
        [echo, 0.25],
      ],
    },
  );
}

function kick(at, gain) {
  let phase = 0;
  play(
    at,
    0.4,
    (t) => {
      phase += (TAU * (44 + 120 * Math.exp(-t * 34))) / RATE;
      const click = t < 0.004 ? noise() * 0.25 * (1 - t / 0.004) : 0;
      return (Math.sin(phase) * Math.exp(-t * 8) + click) * tail(t, 0.4, 0.05);
    },
    { gain },
  );
}

/** One-pole filters as closures: enough for noise-based percussion. */
function highpass(cutoff) {
  const a = Math.exp((-TAU * cutoff) / RATE);
  let low = 0;
  return (x) => {
    low = (1 - a) * x + a * low;
    return x - low;
  };
}
function lowpass(cutoff) {
  const a = Math.exp((-TAU * cutoff) / RATE);
  let low = 0;
  return (x) => {
    low = (1 - a) * x + a * low;
    return low;
  };
}

function hat(at, gain, pan = 0.2) {
  const hp = highpass(7000);
  const hp2 = highpass(5000);
  play(at, 0.06, (t) => hp2(hp(noise())) * Math.exp(-t * 95), { gain, pan });
}

function snap(at, gain) {
  const hp = highpass(1100);
  const lp = lowpass(4200);
  play(
    at,
    0.2,
    (t) => {
      // Three quick bursts, as hands never land together.
      const bursts =
        Math.exp(-t * 60) +
        (t > 0.011 ? Math.exp(-(t - 0.011) * 60) : 0) +
        (t > 0.023 ? Math.exp(-(t - 0.023) * 30) : 0);
      return lp(hp(noise())) * bursts * 0.6;
    },
    {
      gain,
      sends: [
        [dry, 1],
        [wet, 0.35],
      ],
    },
  );
}

/** Filtered noise that climbs: the lift into a new section. */
function riser(at, length, gain) {
  let low = 0;
  let band = 0;
  play(
    at,
    length,
    (t) => {
      const p = t / length;
      const cutoff = 300 * 2 ** (p * 4.4);
      const f = 2 * Math.sin((Math.PI * cutoff) / RATE);
      const high = noise() - low - 0.5 * band;
      band += f * high;
      low += f * band;
      return band * p * p * tail(t, length, 0.02);
    },
    {
      gain,
      sends: [
        [dry, 1],
        [wet, 0.4],
      ],
    },
  );
}

/** The arrival of a section: a low thud and a wash of air. */
function impact(at, gain) {
  play(
    at,
    1.4,
    (t) => Math.sin(TAU * 52 * t) * Math.exp(-t * 4) * attack(t, 0.003),
    {
      gain,
    },
  );
  const lp = lowpass(5200);
  const hp = highpass(1800);
  play(at, 1.6, (t) => hp(lp(noise())) * Math.exp(-t * 3.2) * 0.5, {
    gain: gain * 0.6,
    sends: [
      [dry, 0.6],
      [wet, 0.8],
    ],
  });
}

/* ── The piece ─────────────────────────────────────────────────────────── */

// Each chord: a bass note and a voicing around middle C.
const CHORDS = {
  D: { root: 38, notes: [54, 57, 61, 64] }, // Dmaj9
  Bm: { root: 35, notes: [54, 57, 59, 62] }, // Bm7
  G: { root: 31, notes: [55, 59, 62, 66] }, // Gmaj7
  A: { root: 33, notes: [52, 57, 59, 61] }, // A add9
};

// One chord a bar, twenty-six bars. Scenes start at bars 3, 6, 10, 16, 20, 23.
const BARS = [
  "Bm",
  "G",
  "A",
  "D",
  "Bm",
  "G",
  "D",
  "Bm",
  "G",
  "A",
  "Bm",
  "G",
  "D",
  "A",
  "Bm",
  "A",
  "D",
  "Bm",
  "G",
  "A",
  "D",
  "G",
  "A",
  "D",
  "G",
  "D",
];

// A two-bar tune in D major, as [beat, note, beats].
const TUNE = [
  [
    [0, 78, 0.5],
    [1, 81, 0.5],
    [1.5, 83, 1],
    [3, 81, 0.5],
    [3.5, 78, 0.5],
  ],
  [
    [0, 76, 1],
    [1.5, 74, 0.5],
    [2, 76, 0.5],
    [2.5, 78, 1.5],
  ],
];

/** How much of the band is playing in each bar. */
function section(bar) {
  if (bar < 3) return "intro";
  if (bar < 10) return "full";
  if (bar < 12) return "break";
  if (bar < 14) return "half";
  if (bar < 16) return "build";
  if (bar < 25) return "full";
  return "end";
}

function compose() {
  BARS.forEach((name, bar) => {
    const chord = CHORDS[name];
    const at = bar * BAR;
    const part = section(bar);
    const beat = (n) => at + n * BEAT;

    // Pad under everything, a little more of it where the drums are away.
    const padGain = part === "intro" ? 0.07 : part === "break" ? 0.06 : 0.034;
    chord.notes.forEach((note, index) => {
      pad(at - 0.15, note, BAR + 0.5, padGain, (index - 1.5) * 0.4);
    });

    if (part === "end") {
      // The last chord, rolled once and left to ring.
      [chord.root + 12, ...chord.notes, chord.notes[1] + 12].forEach(
        (note, index) => {
          keys(at + index * 0.035, note, 2.4, 0.11, (index - 2.5) * 0.25);
        },
      );
      bass(at, chord.root, 2.2, 0.26);
      bell(at + 0.02, 86, 2.2, 0.06, 0.2);
      return;
    }

    if (part === "intro") {
      // Two notes a bar: enough to say there is a key, not yet a groove.
      keys(beat(0), chord.notes[1], 1.6, 0.13, -0.2);
      keys(beat(1.5), chord.notes[2], 1.2, 0.07, 0.1);
      keys(beat(2), chord.notes[3], 1.4, 0.1, 0.25);
      keys(beat(3.5), chord.notes[0] + 12, 1.0, 0.065, -0.1);
      bass(beat(0), chord.root + 12, 1.9, 0.13);
      // A pulse on the beat, felt more than heard, so the chat has a clock.
      for (let n = 0; n < 4; n += 1) kick(beat(n), bar === 0 ? 0.07 : 0.11);
      if (bar === 2) {
        for (let n = 0; n < 8; n += 1) hat(beat(n * 0.5), 0.02 + n * 0.012);
        riser(at, BAR, 0.11);
      }
      return;
    }

    // Chord stabs, pushed off the beat.
    const stabs = part === "break" ? [0, 2.5] : [0, 1.5, 2.5, 3.5];
    stabs.forEach((n, hit) => {
      chord.notes.forEach((note, index) => {
        keys(
          beat(n) + index * 0.006,
          note,
          hit === 0 ? 0.9 : 0.45,
          (hit === 0 ? 0.09 : 0.062) * (0.9 + random() * 0.2),
          (index - 1.5) * 0.35,
        );
      });
    });

    // Bass.
    if (part === "break") {
      bass(beat(0), chord.root + 12, 1.8, 0.2);
    } else {
      bass(beat(0), chord.root, 0.7, 0.3);
      bass(beat(1.5), chord.root, 0.4, 0.24);
      bass(beat(2.5), chord.root + 12, 0.3, 0.2);
      bass(beat(3), chord.root, 0.4, 0.26);
      bass(beat(3.5), chord.root + 7, 0.3, 0.2);
    }

    // Drums.
    const kicks =
      part === "full" || part === "build"
        ? [0, 1, 2, 3]
        : part === "half"
          ? [0, 2]
          : [];
    kicks.forEach((n) => kick(beat(n), 0.42));
    if (part === "full" || part === "build") {
      snap(beat(1), 0.2);
      snap(beat(3), 0.2);
    }
    const hatLevel = part === "break" ? 0.022 : part === "half" ? 0.035 : 0.05;
    for (let n = 0; n < 16; n += 1) {
      const accent = [1, 0.3, 0.6, 0.3][n % 4];
      hat(
        beat(n * 0.25),
        hatLevel * accent * (0.85 + random() * 0.3),
        n % 2 ? 0.35 : 0.1,
      );
    }

    // The plucked line: the chord, an octave up, never the same way twice round.
    const order = [0, 2, 1, 3, 2, 1, 3, 2];
    order.forEach((degree, n) => {
      const quiet = part === "break" ? 0.75 : 1;
      pluck(
        beat(n * 0.5),
        chord.notes[degree] + 12,
        0.062 * quiet * (n % 2 ? 0.8 : 1),
        n % 2 ? 0.45 : -0.45,
      );
    });

    // The tune, where the picture has room for one.
    const tuneBars = [6, 7, 8, 9, 16, 17, 18, 19, 23, 24];
    if (tuneBars.includes(bar)) {
      const first = bar >= 23 ? 23 : bar >= 16 ? 16 : 6;
      for (const [n, note, beats] of TUNE[(bar - first) % 2]) {
        bell(beat(n), note, beats * BEAT + 0.4, 0.07, 0.15);
      }
    }

    if (part === "build" && bar === 15) riser(at, BAR, 0.13);
    if (bar === 19 || bar === 22) riser(at + BEAT * 2, BEAT * 2, 0.08);
  });

  // Arrivals.
  impact(3 * BAR, 0.34);
  impact(16 * BAR, 0.3);
  impact(23 * BAR, 0.3);
  impact(25 * BAR, 0.24);
}

/* ── Interface sounds ──────────────────────────────────────────────────── */

function pop(at, step) {
  const from = 420 + step * 46;
  let phase = 0;
  play(
    at,
    0.12,
    (t) => {
      phase += (TAU * (from * (1 + 0.7 * Math.exp(-t * 60)))) / RATE;
      return Math.sin(phase) * Math.exp(-t * 38) * attack(t, 0.002);
    },
    {
      gain: 0.26,
      pan: step % 2 ? 0.3 : -0.3,
      sends: [
        [effects, 1],
        [wet, 0.25],
      ],
    },
  );
}

function tap(at) {
  const lp = lowpass(3000);
  play(
    at,
    0.07,
    (t) =>
      (Math.sin(TAU * 1150 * t) * 0.6 +
        lp(noise()) * 0.5 * Math.exp(-t * 300)) *
      Math.exp(-t * 70) *
      attack(t, 0.001),
    {
      gain: 0.15,
      pan: 0.35,
      sends: [
        [effects, 1],
        [wet, 0.12],
      ],
    },
  );
}

function key(at, pan = 0.35) {
  const lp = lowpass(2400 + random() * 1600);
  const hp = highpass(700);
  play(at, 0.035, (t) => hp(lp(noise())) * Math.exp(-t * 170), {
    gain: 0.1 + random() * 0.05,
    pan,
    sends: [[effects, 1]],
  });
}

function whoosh(at) {
  let low = 0;
  let band = 0;
  play(
    at,
    0.5,
    (t) => {
      const p = t / 0.5;
      const cutoff = 500 + 3200 * Math.sin(Math.PI * p);
      const f = 2 * Math.sin((Math.PI * cutoff) / RATE);
      const high = noise() - low - 0.9 * band;
      band += f * high;
      low += f * band;
      return band * Math.sin(Math.PI * p) ** 2;
    },
    {
      gain: 0.07,
      sends: [
        [effects, 1],
        [wet, 0.3],
      ],
    },
  );
}

function send(at) {
  bell(at, 81, 0.25, 0.07, -0.3, effects);
  bell(at + 0.07, 88, 0.3, 0.07, -0.3, effects);
}

function interfaceSounds(takes) {
  let pops = 0;
  for (const sound of filmSounds()) {
    if (sound.kind === "pop") {
      pop(sound.t, pops % 6);
      pops += 1;
    } else if (sound.kind === "whoosh") {
      whoosh(sound.t);
    } else if (sound.kind === "logo") {
      // The mark assembling: the tonic, opening upwards.
      [62, 69, 74, 78].forEach((note, index) => {
        bell(
          sound.t + index * 0.09,
          note,
          1.6,
          0.07,
          (index - 1.5) * 0.3,
          effects,
        );
      });
    } else if (sound.kind === "typing") {
      for (let t = sound.t; t < sound.to; t += 0.05 + random() * 0.05)
        key(t, -0.35);
    } else if (sound.kind === "send") {
      send(sound.t);
    } else if (sound.kind === "tool") {
      bell(sound.t, 90, 0.5, 0.06, -0.25, effects);
    }
  }

  for (const event of phoneEvents(takes)) {
    if (event.kind === "key") key(event.t);
    if (event.kind !== "tap") continue;
    tap(event.t + 0.1);
    // A repayment recorded is a small good thing; the last one is a bigger one.
    if (event.label === "record-Grace") {
      bell(event.t + 0.35, 81, 0.8, 0.08, 0.3, effects);
      bell(event.t + 0.47, 86, 0.9, 0.08, 0.3, effects);
    }
    if (event.label === "record-Blaise") {
      [74, 78, 81, 86, 90].forEach((note, index) => {
        bell(
          event.t + 0.35 + index * 0.085,
          note,
          1.4,
          0.085,
          0.3 - index * 0.1,
          effects,
        );
      });
    }
    if (event.label === "save") {
      bell(event.t + 0.3, 78, 0.6, 0.07, 0.3, effects);
      bell(event.t + 0.4, 81, 0.7, 0.07, 0.3, effects);
    }
  }
}

/* ── Mixing ────────────────────────────────────────────────────────────── */

/** Push the chords and bass down for an instant after every kick. */
function duck() {
  const envelope = new Float32Array(LENGTH).fill(1);
  BARS.forEach((_, bar) => {
    const part = section(bar);
    const kicks =
      part === "full" || part === "build"
        ? [0, 1, 2, 3]
        : part === "half"
          ? [0, 2]
          : [];
    for (const n of kicks) {
      const from = Math.round((bar * BAR + n * BEAT) * RATE);
      for (let i = 0; i < RATE * 0.28 && from + i < LENGTH; i += 1) {
        const t = i / RATE;
        const dip = 0.42 * Math.exp(-t * 11) * Math.min(1, t / 0.004);
        envelope[from + i] = Math.min(envelope[from + i], 1 - dip);
      }
    }
  });
  for (let i = 0; i < LENGTH; i += 1) {
    ducked.l[i] *= envelope[i];
    ducked.r[i] *= envelope[i];
  }
}

/** A dotted-eighth echo that crosses from one side to the other. */
function delay(input) {
  const output = bus();
  const time = Math.round(BEAT * 0.75 * RATE);
  const feedback = 0.38;
  const dampL = lowpass(3200);
  const dampR = lowpass(3200);
  for (let i = 0; i < LENGTH; i += 1) {
    const backL = i >= time ? output.r[i - time] : 0;
    const backR = i >= time ? output.l[i - time] : 0;
    output.l[i] = dampL(input.l[i] + backL * feedback);
    output.r[i] = dampR(
      (i >= time ? input.r[i - time] * 0.0 : 0) +
        input.r[i] * 0.6 +
        backR * feedback,
    );
  }
  return output;
}

/** A plain room: parallel damped combs into two all-passes, per side. */
function reverb(input) {
  const output = bus();
  const scale = RATE / 44_100;
  const combs = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const passes = [556, 441, 341, 225];
  for (const [side, spread] of [
    ["l", 0],
    ["r", 23],
  ]) {
    const source = input[side];
    const sum = new Float32Array(LENGTH);
    for (const length of combs) {
      const size = Math.round((length + spread) * scale);
      const buffer = new Float32Array(size);
      let position = 0;
      let store = 0;
      for (let i = 0; i < LENGTH; i += 1) {
        const out = buffer[position];
        store = out * 0.72 + store * 0.28;
        buffer[position] = source[i] + store * 0.84;
        position = (position + 1) % size;
        sum[i] += out;
      }
    }
    for (const length of passes) {
      const size = Math.round((length + spread) * scale);
      const buffer = new Float32Array(size);
      let position = 0;
      for (let i = 0; i < LENGTH; i += 1) {
        const held = buffer[position];
        const out = held - sum[i];
        buffer[position] = sum[i] + held * 0.5;
        position = (position + 1) % size;
        sum[i] = out;
      }
    }
    output[side].set(sum);
  }
  return output;
}

function mix() {
  duck();
  const echoed = delay(echo);
  const room = reverb(wet);
  const left = new Float32Array(LENGTH);
  const right = new Float32Array(LENGTH);
  let peak = 0;
  for (let i = 0; i < LENGTH; i += 1) {
    const t = i / RATE;
    // Out over the last second, and no click on the very first sample.
    const fade =
      Math.min(1, t / 0.02) * Math.min(1, Math.max(0, (DURATION - t) / 1.1));
    for (const [out, side] of [
      [left, "l"],
      [right, "r"],
    ]) {
      const sample =
        ducked[side][i] +
        dry[side][i] +
        effects[side][i] * 1.15 +
        echoed[side][i] * 0.5 +
        room[side][i] * 0.028;
      // A soft ceiling rather than a hard one.
      out[i] = Math.tanh(sample * 1.5) * fade;
      peak = Math.max(peak, Math.abs(out[i]));
    }
  }
  const level = 0.89 / peak;
  for (let i = 0; i < LENGTH; i += 1) {
    left[i] *= level;
    right[i] *= level;
  }
  return { left, right, peak };
}

function wav(left, right) {
  const data = Buffer.alloc(LENGTH * 4);
  for (let i = 0; i < LENGTH; i += 1) {
    data.writeInt16LE(
      Math.round(Math.max(-1, Math.min(1, left[i])) * 32767),
      i * 4,
    );
    data.writeInt16LE(
      Math.round(Math.max(-1, Math.min(1, right[i])) * 32767),
      i * 4 + 2,
    );
  }
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(2, 22);
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 4, 28);
  header.writeUInt16LE(4, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function main() {
  const takes = {};
  for (const clip of CLIPS) {
    takes[clip.take] = JSON.parse(
      await readFile(path.join(BUILD, "takes", clip.take, "take.json"), "utf8"),
    );
  }
  compose();
  interfaceSounds(takes);
  const { left, right, peak } = mix();
  await mkdir(BUILD, { recursive: true });
  await writeFile(path.join(BUILD, "soundtrack.wav"), wav(left, right));
  console.log(
    `soundtrack.wav: ${DURATION} s, peak before levelling ${peak.toFixed(2)}`,
  );
}

await main();
