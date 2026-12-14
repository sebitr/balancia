/**
 * The film's schedule: what happens when.
 *
 * Read by the picture (timeline.js, in a browser) and by the sound
 * (music.mjs, in Node), so a tap is heard on the frame it is seen. Nothing in
 * here touches a document or a file.
 *
 * Time is in seconds. The piece runs at 120 beats a minute, a bar is two
 * seconds, and every scene starts on a bar line.
 */

export const WIDTH = 1920;
export const HEIGHT = 1080;
export const FPS = 60;
export const DURATION = 52;
export const BPM = 120;

export const SCENES = {
  mess: { from: 0, to: 6 },
  add: { from: 6, to: 12 },
  split: { from: 12, to: 20 },
  assistant: { from: 20, to: 32 },
  settle: { from: 32, to: 40 },
  yours: { from: 40, to: 46 },
  go: { from: 46, to: 52 },
};

/**
 * What the phone shows. Each clip plays one recorded take between the film
 * times of its first and last anchor; an anchor pairs a film time with a time
 * in the take, and the take runs at whatever speed joins two of them. Idle
 * waits in a take are squeezed here rather than re-recorded.
 */
export const CLIPS = [
  {
    take: "add",
    anchors: [
      [6.0, 0.4],
      [6.7, 1.1],
      // The route's loading skeleton, between the tap and the sheet: real,
      // and half a second of an empty phone. It is run through quickly.
      [6.9, 1.6],
      [12.0, 6.3],
      [18.0, 13.3],
      [20.2, 16.4],
    ],
  },
  {
    take: "assistant",
    fade: 0.35,
    anchors: [
      [20.0, 0.4],
      [24.6, 1.9],
      [29.0, 8.2],
      [32.2, 8.2],
    ],
  },
  {
    take: "settle",
    fade: 0.3,
    anchors: [
      [32.0, 0.4],
      [38.4, 10.9],
      [40.4, 12.9],
    ],
  },
];

/** The time in a clip's take that a film time shows. */
export function takeTime(clip, t) {
  const { anchors } = clip;
  if (t <= anchors[0][0]) return anchors[0][1];
  for (let i = 1; i < anchors.length; i += 1) {
    const [t1, s1] = anchors[i];
    if (t <= t1) {
      const [t0, s0] = anchors[i - 1];
      return s0 + ((t - t0) / (t1 - t0)) * (s1 - s0);
    }
  }
  return anchors[anchors.length - 1][1];
}

/** The film time at which a moment of a clip's take is on screen, or null. */
export function filmTime(clip, s) {
  const { anchors } = clip;
  for (let i = 1; i < anchors.length; i += 1) {
    const [t0, s0] = anchors[i - 1];
    const [t1, s1] = anchors[i];
    if (s1 === s0) continue;
    if (s >= s0 && s <= s1) return t0 + ((s - s0) / (s1 - s0)) * (t1 - t0);
  }
  return null;
}

/** The clip on screen at a film time: the last one that has started. */
export function clipAt(t) {
  let current = null;
  for (const clip of CLIPS) {
    if (t >= clip.anchors[0][0]) current = clip;
  }
  return current;
}

/**
 * Every tap and keystroke of every take, at the film time it is seen.
 * `takes` maps a take's name to its `take.json`.
 */
export function phoneEvents(takes) {
  const events = [];
  CLIPS.forEach((clip, index) => {
    const take = takes[clip.take];
    if (!take) return;
    const next = CLIPS[index + 1];
    const until = next ? next.anchors[0][0] : Infinity;
    for (const event of take.events) {
      const t = filmTime(clip, event.t);
      if (t === null || t >= until) continue;
      events.push({ ...event, t, take: clip.take });
    }
  });
  return events.sort((a, b) => a.t - b.t);
}

/**
 * Scene 1: the group chat. `at` is when each bubble lands. The first is
 * already there at time zero, with the line above it: GitHub shows a video's
 * first frame until somebody presses play, so the first frame has to be a
 * picture of something.
 */
export const MESS = [
  {
    at: -1,
    who: "Blaise",
    side: "left",
    text: "who paid for the apartment again?",
  },
  {
    at: 0.6,
    who: "Grace",
    side: "right",
    text: "I got the tasting menu… I think",
  },
  {
    at: 1.3,
    who: "Ada",
    side: "left",
    text: "taxi, boat tour AND the deposit",
  },
  {
    at: 2.0,
    who: "Blaise",
    side: "right",
    text: "the perfume was in dollars btw",
  },
  { at: 2.7, who: "Grace", side: "left", text: "ok so… who owes whom??" },
];
export const MESS_COLLAPSE = 3.5;
export const MESS_LOGO = 4.0;

/**
 * Scene 4: the conversation. The requests are written here; the answers are
 * filled in from what the instance returned (see `chatScript`).
 */
export const CHAT = {
  panelIn: 20.1,
  turns: [
    {
      typeFrom: 20.9,
      send: 23.5,
      tool: "balancia_add_expense",
      toolFrom: 23.75,
      toolDone: 24.6,
      replyFrom: 24.75,
      replyTo: 26.3,
    },
    {
      typeFrom: 27.3,
      send: 28.5,
      tool: "balancia_get_group",
      toolFrom: 28.7,
      toolDone: 29.3,
      replyFrom: 29.45,
      replyTo: 30.7,
    },
  ],
};

const euro = (amount) =>
  `€${amount.replace(/\s*EUR$/, "").replace(/^[+-]/, "")}`;

/** The words of scene 4, with the server's own figures in them. */
export function chatScript(assistant) {
  const { created } = assistant.added;
  const yours = created.sharedBy.find((share) => /Ada/.test(share.member));
  const balances = assistant.group.currencies[0].balances;
  const owing = balances.filter((row) => !row.isYou);
  return [
    {
      ask: `Blaise paid ${euro(created.amount)} for pastéis de Belém in Lisbon. Split it between the three of us.`,
      reply: `Done. ${created.description}, ${euro(created.amount)}, paid by ${created.paidBy[0].member} and split three ways. Your share is ${euro(yours.owes)}.`,
    },
    {
      ask: "Who owes whom now?",
      reply: owing
        .map((row) => `${row.member} owes you ${euro(row.balance)}.`)
        .join(" "),
    },
  ];
}

/** The repayments scene 5 counts down through, from the same answer. */
export function repayments(assistant) {
  return assistant.group.currencies[0].repaymentsThatSettleIt.map((row) => ({
    from: row.from,
    amount: Number(row.amount.replace(/\s*EUR$/, "")),
  }));
}

/** Scene 6: what the README says of the project, one card each. */
export const FACTS = [
  { title: "Open source", text: "AGPL-3.0. Read every line." },
  { title: "No paid tier", text: "Every feature, for everyone." },
  { title: "Guests join by link", text: "No account, no app to install." },
  { title: "Encrypted cloud backup", text: "Only you hold the key." },
  { title: "Leave anytime", text: "Export to JSON, CSV or Excel." },
  { title: "Coming from Splitwise?", text: "Import it, with a preview first." },
];

export const TERMINAL = [
  {
    at: 40.7,
    to: 42.5,
    text: "curl -fsSLO https://github.com/sebitr/balancia/releases/latest/download/bootstrap.sh",
  },
  { at: 42.9, to: 43.5, text: "sh bootstrap.sh" },
];

/**
 * Sounds that belong to the picture rather than to the phone: bubbles, cuts,
 * messages. The phone's own taps and keys come from `phoneEvents`.
 */
export function filmSounds() {
  const sounds = [];
  for (const bubble of MESS) {
    if (bubble.at >= 0) sounds.push({ t: bubble.at, kind: "pop" });
  }
  sounds.push({ t: MESS_COLLAPSE, kind: "whoosh" });
  sounds.push({ t: MESS_LOGO + 0.15, kind: "logo" });
  for (const scene of ["add", "split", "assistant", "settle", "yours", "go"]) {
    sounds.push({ t: SCENES[scene].from - 0.18, kind: "whoosh" });
  }
  for (const turn of CHAT.turns) {
    sounds.push({ t: turn.typeFrom, to: turn.send - 0.15, kind: "typing" });
    sounds.push({ t: turn.send, kind: "send" });
    sounds.push({ t: turn.toolDone, kind: "tool" });
  }
  for (const line of TERMINAL) {
    sounds.push({ t: line.at, to: line.to, kind: "typing" });
  }
  FACTS.forEach((_, index) => {
    sounds.push({ t: 41.0 + index * 0.5, kind: "pop" });
  });
  return sounds;
}
