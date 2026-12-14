/**
 * Draws any frame of the film from its time alone.
 *
 * `window.film.draw(t)` sets every moving property on the page for the time
 * `t` and resolves once the phone's picture for that time has decoded. It
 * keeps no state between calls and reads no clock, so frames can be asked for
 * in any order, at any pace — which is what lets render.mjs take them one at
 * a time and still get sixty identical frames a second.
 */
import {
  CHAT,
  CLIPS,
  FACTS,
  MESS,
  MESS_COLLAPSE,
  MESS_LOGO,
  SCENES,
  TERMINAL,
  chatScript,
  clipAt,
  filmTime,
  phoneEvents,
  repayments,
  takeTime,
} from "./film.mjs";

/* ── Small maths ───────────────────────────────────────────────────────── */

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const span = (t, from, to) => clamp((t - from) / (to - from));
const mix = (a, b, p) => a + (b - a) * p;
const outCubic = (p) => 1 - (1 - p) ** 3;
const outQuint = (p) => 1 - (1 - p) ** 5;
const inCubic = (p) => p ** 3;
const inOut = (p) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
const outBack = (p) => 1 + 2.4 * (p - 1) ** 3 + 1.4 * (p - 1) ** 2;

/** A value that moves between keyframes `[time, value]`, eased per segment. */
function track(t, frames, easing = inOut) {
  if (t <= frames[0][0]) return frames[0][1];
  for (let i = 1; i < frames.length; i += 1) {
    if (t <= frames[i][0]) {
      const [t0, v0] = frames[i - 1];
      const [t1, v1] = frames[i];
      return mix(v0, v1, easing(span(t, t0, t1)));
    }
  }
  return frames[frames.length - 1][1];
}

const $ = (id) => document.getElementById(id);
const euros = (value) =>
  `€${value.toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

function show(element, visible) {
  element.style.visibility = visible ? "visible" : "hidden";
}

/** Rise-and-fade: the entrance most things on the page use. */
function rise(element, p, { distance = 34, blur = 10 } = {}) {
  const eased = outQuint(clamp(p));
  element.style.opacity = String(eased);
  element.style.transform = `translateY(${(1 - eased) * distance}px)`;
  element.style.filter = eased < 1 ? `blur(${(1 - eased) * blur}px)` : "none";
}

/** Split an element's text into word spans, once, for a staggered entrance. */
function words(element) {
  const nodes = [];
  const walk = (node) => {
    for (const child of [...node.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE) {
        const fragment = document.createDocumentFragment();
        for (const part of child.textContent.split(/(\s+)/)) {
          if (!part) continue;
          if (/^\s+$/.test(part)) {
            fragment.append(document.createTextNode(" "));
            continue;
          }
          const word = document.createElement("span");
          word.className = "w";
          word.textContent = part;
          fragment.append(word);
          nodes.push(word);
        }
        child.replaceWith(fragment);
      } else {
        walk(child);
      }
    }
  };
  walk(element);
  return nodes;
}

function revealWords(nodes, t, from, { stagger = 0.07, length = 0.6 } = {}) {
  nodes.forEach((node, index) => {
    rise(
      node,
      span(t, from + index * stagger, from + index * stagger + length),
      {
        distance: 46,
      },
    );
  });
}

const MARK = `<svg viewBox="0 0 32 26" xmlns="http://www.w3.org/2000/svg">
  <circle class="dot" cx="16" cy="4.5" r="4.4" fill="#F97360"/>
  <rect class="bar" x="0" y="14.75" width="32" height="4.5" rx="2.25" fill="#faf7f2"/>
  <path class="bowl" d="M9.5 25a6.5 6.5 0 0 0 13 0Z" fill="#faf7f2" transform="translate(0 -4)"/>
</svg>`;

/** The mark assembles: the bar draws, the bowl rises, the dot drops in. */
function drawMark(element, p) {
  const bar = element.querySelector(".bar");
  const bowl = element.querySelector(".bowl");
  const dot = element.querySelector(".dot");
  const barP = outQuint(span(p, 0, 0.5));
  bar.setAttribute("width", String(32 * barP));
  bar.setAttribute("x", String(16 - 16 * barP));
  const bowlP = outBack(span(p, 0.25, 0.7));
  bowl.style.opacity = String(span(p, 0.25, 0.45));
  bowl.setAttribute("transform", `translate(0 ${-4 + (1 - bowlP) * 6})`);
  const dotP = outBack(span(p, 0.45, 1));
  dot.style.opacity = String(span(p, 0.45, 0.6));
  dot.setAttribute("cy", String(4.5 - (1 - dotP) * 14));
}

/* ── Set-up: everything that exists for the whole film ─────────────────── */

const state = {};

async function load() {
  const json = (url) => fetch(url).then((response) => response.json());
  const names = [...new Set(CLIPS.map((clip) => clip.take))];
  const takes = Object.fromEntries(
    await Promise.all(
      names.map(async (name) => [
        name,
        await json(`build/takes/${name}/take.json`),
      ]),
    ),
  );
  const assistant = await json("build/assistant.json");
  state.takes = takes;
  state.events = phoneEvents(takes);
  state.taps = state.events.filter((event) => event.kind === "tap");
  state.keys = state.events.filter((event) => event.kind === "key");
  state.tap = Object.fromEntries(
    state.taps.map((event) => [event.label, event.t]),
  );
  state.script = chatScript(assistant);
  state.repayments = repayments(assistant);

  const markTime = (take, label) => {
    const clip = CLIPS.find((candidate) => candidate.take === take);
    const event = takes[take].events.find(
      (candidate) => candidate.kind === "mark" && candidate.label === label,
    );
    return event ? filmTime(clip, event.t) : null;
  };
  state.categoryAt = markTime("add", "category");

  // The phone's two picture layers: the take on screen, and the one it is
  // fading from.
  const screen = $("screen");
  for (const id of ["frame-b", "frame-a"]) {
    const image = new Image();
    image.id = id;
    image.alt = "";
    image.decoding = "sync";
    screen.insertBefore(image, $("taps"));
  }
  for (let i = 0; i < 4; i += 1) {
    for (const kind of ["tap", "tap ring"]) {
      const mark = document.createElement("div");
      mark.className = kind;
      $("taps").append(mark);
    }
  }

  // Scene 1.
  const rows = [190, 334, 478, 622, 766];
  state.bubbles = MESS.map((message, index) => {
    const bubble = document.createElement("div");
    bubble.className = `bubble ${message.side}`;
    bubble.innerHTML = `<small>${message.who}</small>${message.text}`;
    bubble.style.top = `${rows[index]}px`;
    bubble.style[message.side] =
      `${message.side === "left" ? 250 + (index % 3) * 46 : 250 + (index % 2) * 70}px`;
    $("bubbles").append(bubble);
    return bubble;
  });
  $("intro-mark").innerHTML = MARK;
  $("go-mark").innerHTML = MARK;

  // Headlines.
  state.headlines = {};
  for (const scene of ["add", "split", "assistant", "settle"]) {
    const root = $(`copy-${scene}`);
    state.headlines[scene] = {
      kicker: root.querySelector(".kicker"),
      words: words(root.querySelector("h1")),
    };
  }
  state.yoursWords = words($("yours").querySelector("h1"));

  // Scene 3.
  const pill = document.createElement("div");
  pill.id = "methods-pill";
  $("methods").prepend(pill);
  state.methods = [...$("methods").querySelectorAll("span")];
  state.shares = [...$("shares").querySelectorAll(".share")];

  // Scene 4.
  state.messages = [];
  CHAT.turns.forEach((turn, index) => {
    const make = (className, html) => {
      const node = document.createElement("div");
      node.className = `msg ${className}`;
      node.innerHTML = html;
      $("messages").append(node);
      return node;
    };
    const user = make("user", state.script[index].ask);
    const tool = make(
      "tool",
      `<span class="state"><span class="ring"></span><span class="tick"></span></span>${turn.tool}<small>Lisbon trip</small>`,
    );
    const reply = make("reply", state.script[index].reply);
    state.messages.push({ user, tool, reply, replyWords: words(reply) });
  });

  // Scene 5.
  state.repayRows = state.repayments.map((repayment) => {
    const row = document.createElement("div");
    row.className = "repay";
    row.innerHTML = `<span class="box"><i></i></span>${repayment.from} pays you back<span class="amount">${euros(repayment.amount)}</span>`;
    $("repayments").append(row);
    return row;
  });

  // Scene 6.
  state.facts = FACTS.map((fact) => {
    const card = document.createElement("div");
    card.className = "fact";
    card.innerHTML = `<b>${fact.title}</b><span>${fact.text}</span>`;
    $("facts").append(card);
    return card;
  });

  await document.fonts.ready;
  await Promise.all(
    [
      "400 20px 'Instrument Sans'",
      "600 20px 'Instrument Sans'",
      "20px 'Instrument Serif'",
      "20px GeistMono",
    ].map((font) => document.fonts.load(font)),
  );
}

/* ── The scenes ────────────────────────────────────────────────────────── */

function drawBackgrounds(t) {
  // Cream opens from the mark at the end of scene 1.
  const open = inOut(span(t, 5.5, 6.15));
  $("bg-cream").style.clipPath = `circle(${open * 1500}px at 960px 430px)`;
  show($("bg-cream"), t >= 5.5 && t < 40.6);
  // …and the dark closes over it from below for scene 6.
  const close = inOut(span(t, 39.7, 40.35));
  $("bg-dark2").style.clipPath = `inset(${(1 - close) * 100}% 0 0 0)`;
  show($("bg-dark2"), t >= 39.7);
  // The warm shapes behind the phone drift, slowly, the whole time.
  const drift = (t - 6) / 34;
  document.querySelector(".blob-a").style.transform =
    `translate(${Math.sin(drift * 5) * 70}px, ${drift * 90}px)`;
  document.querySelector(".blob-b").style.transform =
    `translate(${Math.cos(drift * 4) * -90}px, ${drift * -70}px)`;
}

function drawMess(t) {
  const root = $("mess");
  show(root, t < 6.2);
  if (t >= 6.2) return;
  $("mess-kicker").style.opacity = String(
    1 - span(t, MESS_COLLAPSE - 0.1, MESS_COLLAPSE + 0.3),
  );
  MESS.forEach((message, index) => {
    const bubble = state.bubbles[index];
    const pop = outBack(span(t, message.at, message.at + 0.42));
    const visible = span(t, message.at, message.at + 0.14);
    const away = inCubic(
      span(t, MESS_COLLAPSE + index * 0.04, MESS_COLLAPSE + 0.5 + index * 0.04),
    );
    // Earlier bubbles ease up a little as later ones land under them.
    const settle = MESS.slice(index + 1).reduce(
      (sum, later) => sum + outCubic(span(t, later.at, later.at + 0.4)) * 6,
      0,
    );
    const rest = state.rest ?? (state.rest = new Map());
    if (!rest.has(bubble)) {
      bubble.style.transform = "none";
      const still = bubble.getBoundingClientRect();
      rest.set(bubble, {
        x: still.left + still.width / 2,
        y: still.top + still.height / 2,
      });
    }
    const home = rest.get(bubble);
    const dx = (960 - home.x) * away;
    const dy = (365 - home.y) * away - settle;
    const scale = mix(0.72, 1, pop) * mix(1, 0.12, away);
    bubble.style.transformOrigin =
      message.side === "left" ? "0% 100%" : "100% 100%";
    if (away > 0) bubble.style.transformOrigin = "50% 50%";
    bubble.style.transform = `translate(${dx}px, ${dy}px) scale(${scale})`;
    bubble.style.opacity = String(visible * (1 - span(away, 0.55, 1)));
  });

  const intro = $("intro");
  const out = span(t, 5.5, 5.95);
  intro.style.opacity = String(1 - out);
  intro.style.transform = `scale(${1 + out * 0.08})`;
  const markP = span(t, MESS_LOGO, MESS_LOGO + 0.9);
  $("intro-mark").style.opacity = String(span(t, MESS_LOGO, MESS_LOGO + 0.1));
  drawMark($("intro-mark"), markP);
  rise($("intro-name"), span(t, MESS_LOGO + 0.3, MESS_LOGO + 1.0), {
    distance: 60,
  });
  rise($("intro-line"), span(t, MESS_LOGO + 0.65, MESS_LOGO + 1.3));
}

/** The kicker and headline of a phone scene come in at its start, leave at its end. */
function drawHeadline(scene, t, { stay = false } = {}) {
  const { from, to } = SCENES[scene];
  const root = $(`copy-${scene}`);
  const on = t >= from - 0.05 && t < to + 0.05;
  show(root, on);
  if (!on) return false;
  const { kicker, words: nodes } = state.headlines[scene];
  rise(kicker, span(t, from + 0.1, from + 0.6));
  revealWords(nodes, t, from + 0.18);
  const leave = stay ? 0 : inCubic(span(t, to - 0.32, to));
  root.style.opacity = String(1 - leave);
  root.style.transform = `translateY(${-leave * 30}px)`;
  return true;
}

function drawAdd(t) {
  if (!drawHeadline("add", t)) return;
  const { from } = SCENES.add;
  const rowsAt = {
    amount: state.tap.amount ?? from + 2,
    what: state.tap.description ?? from + 3.5,
    category: state.categoryAt ?? from + 5,
  };
  for (const row of $("readout").querySelectorAll(".row")) {
    rise(
      row,
      span(t, rowsAt[row.dataset.row] - 0.05, rowsAt[row.dataset.row] + 0.45),
      {
        distance: 24,
      },
    );
  }
  const typed = state.keys.filter((key) => key.take === "add" && key.t <= t);
  const text = typed.map((key) => key.character).join("");
  // The first keys are the amount; the description starts at its first letter.
  const split = text.search(/[A-Za-z]/);
  const amount = split === -1 ? text : text.slice(0, split);
  const what = split === -1 ? "" : text.slice(split);
  $("ro-amount").textContent = amount ? `€${amount}` : "";
  $("ro-what").textContent = what;
  const badge = $("ro-badge");
  const badgeP = outBack(
    span(t, rowsAt.category + 0.25, rowsAt.category + 0.7),
  );
  badge.style.opacity = String(
    span(t, rowsAt.category + 0.25, rowsAt.category + 0.4),
  );
  badge.style.transform = `scale(${mix(0.7, 1, badgeP)})`;
}

const TOTAL = 48.6;

function drawSplit(t) {
  if (!drawHeadline("split", t)) return;
  const { from } = SCENES.split;
  const switches = [
    { at: from, method: 0 },
    { at: state.tap.shares, method: 1 },
    { at: state.tap.exact, method: 2 },
    { at: state.tap.percent, method: 3 },
    { at: state.tap.equally, method: 0 },
  ].filter((entry) => entry.at !== undefined);

  rise($("methods"), span(t, from + 0.45, from + 1.0));
  rise($("shares"), span(t, from + 0.6, from + 1.15));
  rise($("sum"), span(t, from + 0.8, from + 1.35));

  // The white pill slides from one method to the next on each tap.
  const boxes = state.methods.map((node) => ({
    left: node.offsetLeft,
    width: node.offsetWidth,
  }));
  let left = boxes[0].left;
  let width = boxes[0].width;
  let active = 0;
  for (let i = 1; i < switches.length; i += 1) {
    const p = outQuint(span(t, switches[i].at + 0.12, switches[i].at + 0.5));
    const target = boxes[switches[i].method];
    left = mix(left, target.left, p);
    width = mix(width, target.width, p);
    if (t >= switches[i].at + 0.2) active = switches[i].method;
  }
  const pill = $("methods-pill");
  pill.style.left = `${left}px`;
  pill.style.width = `${width}px`;
  state.methods.forEach((node, index) => {
    node.style.color = index === active ? "var(--ink)" : "var(--quiet)";
    node.style.fontWeight = index === active ? "600" : "500";
  });
  // Ada takes a second share on the plus, and gives it back on Exact.
  const more =
    state.tap.plus === undefined
      ? 0
      : outQuint(span(t, state.tap.plus + 0.12, state.tap.plus + 0.6));
  const back =
    state.tap.exact === undefined
      ? 0
      : outQuint(span(t, state.tap.exact + 0.12, state.tap.exact + 0.6));
  const weight = [1 + more - back, 1, 1];
  const sum = weight.reduce((a, b) => a + b, 0);
  const room = 860 - 20;
  let given = 0;
  state.shares.forEach((node, index) => {
    const part = weight[index] / sum;
    const last = index === state.shares.length - 1;
    const amount = last
      ? Math.round((TOTAL - given) * 100) / 100
      : Math.round(TOTAL * part * 100) / 100;
    given += amount;
    node.style.width = `${room * part}px`;
    node.querySelector("span").textContent = euros(amount);
  });
}

function drawAssistant(t) {
  if (!drawHeadline("assistant", t)) return;
  const chat = $("chat");
  const enter = outQuint(span(t, CHAT.panelIn, CHAT.panelIn + 0.7));
  chat.style.opacity = String(enter);
  chat.style.transform = `translateY(${(1 - enter) * 50}px) scale(${mix(0.97, 1, enter)})`;
  rise($("clients"), span(t, CHAT.panelIn + 0.5, CHAT.panelIn + 1.1));

  let composer = "";
  CHAT.turns.forEach((turn, index) => {
    const { user, tool, reply, replyWords } = state.messages[index];
    const ask = state.script[index].ask;
    if (t >= turn.typeFrom && t < turn.send) {
      const p = span(t, turn.typeFrom, turn.send - 0.2);
      composer = ask.slice(0, Math.round(ask.length * p));
    }
    const sent = t >= turn.send;
    user.style.display = sent ? "" : "none";
    if (sent) {
      const p = outQuint(span(t, turn.send, turn.send + 0.4));
      user.style.opacity = String(p);
      user.style.transform = `translateY(${(1 - p) * 26}px) scale(${mix(0.94, 1, p)})`;
      user.style.transformOrigin = "100% 100%";
    }
    const called = t >= turn.toolFrom;
    tool.style.display = called ? "" : "none";
    if (called) {
      rise(tool, span(t, turn.toolFrom, turn.toolFrom + 0.35), {
        distance: 16,
        blur: 0,
      });
      const done = t >= turn.toolDone;
      const ring = tool.querySelector(".ring");
      const tick = tool.querySelector(".tick");
      ring.style.opacity = done ? "0" : "1";
      ring.style.transform = `rotate(${(t - turn.toolFrom) * 540}deg)`;
      const tickP = outBack(span(t, turn.toolDone, turn.toolDone + 0.35));
      tick.style.opacity = done ? "1" : "0";
      tick.style.transform = `scale(${mix(0.4, 1, tickP)})`;
    }
    const answering = t >= turn.replyFrom;
    reply.style.display = answering ? "" : "none";
    if (answering) {
      const each = (turn.replyTo - turn.replyFrom) / replyWords.length;
      replyWords.forEach((node, wordIndex) => {
        const p = span(
          t,
          turn.replyFrom + wordIndex * each,
          turn.replyFrom + wordIndex * each + 0.22,
        );
        node.style.opacity = String(p);
      });
    }
  });
  $("composer-text").textContent = composer;
  $("composer-text").style.color = "var(--ink)";
  $("caret").style.opacity =
    composer && Math.floor(t * 2.5) % 2 === 0 ? "1" : composer ? "0.25" : "0";
  if (!composer) {
    $("composer-text").textContent = "Ask about your groups…";
    $("composer-text").style.color = "var(--quiet)";
  }
  const pressed = CHAT.turns.some(
    (turn) => t >= turn.send - 0.05 && t < turn.send + 0.18,
  );
  $("send").style.transform = `scale(${pressed ? 0.86 : 1})`;
}

function drawSettle(t) {
  if (!drawHeadline("settle", t)) return;
  const { from } = SCENES.settle;
  rise($("counter"), span(t, from + 0.45, from + 1.0));
  const paidAt = state.repayments.map(
    (repayment) => (state.tap[`record-${repayment.from}`] ?? from + 3) + 0.3,
  );
  let owed = state.repayments.reduce(
    (sum, repayment) => sum + repayment.amount,
    0,
  );
  state.repayments.forEach((repayment, index) => {
    owed -=
      repayment.amount * outCubic(span(t, paidAt[index], paidAt[index] + 0.7));
    const row = state.repayRows[index];
    rise(row, span(t, from + 0.7 + index * 0.14, from + 1.25 + index * 0.14), {
      distance: 20,
    });
    const tick = row.querySelector("i");
    const p = outBack(span(t, paidAt[index], paidAt[index] + 0.4));
    tick.style.opacity = t >= paidAt[index] ? "1" : "0";
    tick.style.transform = `scale(${mix(0.3, 1, p)})`;
  });
  $("counter-figure").textContent = euros(
    Math.max(0, Math.round(owed * 100) / 100),
  );
  const squareAt = paidAt[paidAt.length - 1] + 0.7;
  const square = t >= squareAt;
  $("counter-label").textContent = square ? "All square" : "Owed to you";
  $("counter-label").style.color = square ? "var(--green-ink)" : "var(--quiet)";
  const bump = outBack(span(t, squareAt, squareAt + 0.5));
  $("counter-figure").style.transform =
    `scale(${square ? mix(1.08, 1, bump) : 1})`;
  $("counter-figure").style.transformOrigin = "0% 60%";
}

function drawYours(t) {
  const { from, to } = SCENES.yours;
  const root = $("yours");
  const on = t >= from - 0.3 && t < to + 0.05;
  show(root, on);
  if (!on) return;
  rise(root.querySelector(".kicker"), span(t, from + 0.15, from + 0.65));
  revealWords(state.yoursWords, t, from + 0.2);
  const terminal = $("terminal");
  rise(terminal, span(t, from + 0.4, from + 1.0), { distance: 50 });

  let html = "";
  for (const line of TERMINAL) {
    if (t < line.at - 0.25) break;
    const p = span(t, line.at, line.to);
    html += `<span class="prompt">$ </span>${line.text.slice(0, Math.round(line.text.length * p))}`;
    if (p < 1) {
      html += Math.floor(t * 3) % 2 === 0 ? "▍" : " ";
      break;
    }
    html += "\n";
  }
  if (t >= 43.8) {
    html += `\n<span class="note"># Docker and its Compose plugin.\n# Nothing else on the host.</span>`;
  }
  $("terminal-text").innerHTML = html;

  state.facts.forEach((card, index) => {
    const at = 41.0 + index * 0.5;
    const p = outBack(span(t, at, at + 0.5));
    card.style.opacity = String(span(t, at, at + 0.2));
    card.style.transform = `translateY(${(1 - p) * 40}px) scale(${mix(0.92, 1, p)})`;
  });
  const leave = inCubic(span(t, to - 0.3, to));
  root.style.opacity = String(1 - leave);
  root.style.transform = `scale(${1 - leave * 0.04})`;
}

function drawGo(t) {
  const { from } = SCENES.go;
  const root = $("go");
  show(root, t >= from - 0.05);
  if (t < from - 0.05) return;
  $("go-mark").style.opacity = String(span(t, from + 0.05, from + 0.2));
  drawMark($("go-mark"), span(t, from + 0.05, from + 0.95));
  rise($("go-name"), span(t, from + 0.3, from + 1.0), { distance: 60 });
  rise($("go-line"), span(t, from + 0.6, from + 1.25));
  [...document.querySelectorAll("#go-links .link")].forEach((link, index) => {
    const at = from + 1.15 + index * 0.18;
    const p = outBack(span(t, at, at + 0.55));
    link.style.opacity = String(span(t, at, at + 0.2));
    link.style.transform = `translateY(${(1 - p) * 44}px) scale(${mix(0.94, 1, p)})`;
  });
  rise($("go-foot"), span(t, from + 1.9, from + 2.5));
  // A slow breath on the demo link, so the last seconds are not a still.
  const primary = document.querySelector("#go-links .primary");
  if (t > from + 2.2) {
    const breath = Math.sin((t - from - 2.2) * Math.PI) * 0.012;
    primary.style.transform = `scale(${1 + Math.max(0, breath)})`;
  }
}

/* ── The phone ─────────────────────────────────────────────────────────── */

function frameAt(take, s) {
  const { frames } = take;
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid].t <= s) lo = mid;
    else hi = mid - 1;
  }
  return frames[lo].file;
}

async function setImage(image, url) {
  if (image.dataset.url === url) return;
  image.dataset.url = url;
  image.src = url;
  try {
    await image.decode();
  } catch {
    // A frame that fails to decode keeps the previous picture.
  }
}

async function drawPhone(t) {
  const phone = $("phone");
  const on = t >= 5.9 && t < 40.5;
  show(phone, on);
  if (!on) return;

  // Where it stands: right of the headline, further right beside the chat.
  const x = track(t, [
    [6.0, 1400],
    [20.0, 1400],
    [20.9, 1560],
    [31.9, 1560],
    [32.8, 1400],
  ]);
  const enter = outQuint(span(t, 6.0, 7.0));
  const leave = inCubic(span(t, 39.75, 40.4));
  const y = 540 + (1 - enter) * 620 + leave * 900;
  // A slow push-in across each scene keeps a held screen alive.
  const scale = track(
    t,
    [
      [6.0, 1.07],
      [12.0, 1.1],
      [20.0, 1.13],
      [20.9, 1.08],
      [32.0, 1.1],
      [32.8, 1.1],
      [40.0, 1.14],
    ],
    (p) => p,
  );
  const turn = (1 - enter) * -22 + Math.sin(t * 0.45) * 1.2;
  phone.style.transform = `translate(${x - 207}px, ${y - 434}px) perspective(2600px) rotateY(${turn}deg) rotateX(${(1 - enter) * 10}deg) scale(${scale})`;

  const clip = clipAt(t) ?? CLIPS[0];
  const index = CLIPS.indexOf(clip);
  const top = $("frame-a");
  const under = $("frame-b");
  const jobs = [
    setImage(
      top,
      `build/takes/${clip.take}/${frameAt(state.takes[clip.take], takeTime(clip, t))}`,
    ),
  ];
  const fade = clip.fade
    ? span(t, clip.anchors[0][0], clip.anchors[0][0] + clip.fade)
    : 1;
  if (fade < 1 && index > 0) {
    const before = CLIPS[index - 1];
    jobs.push(
      setImage(
        under,
        `build/takes/${before.take}/${frameAt(state.takes[before.take], takeTime(before, t))}`,
      ),
    );
    top.style.opacity = String(fade);
    under.style.opacity = "1";
  } else {
    top.style.opacity = "1";
    under.style.opacity = "0";
  }
  await Promise.all(jobs);

  // A touch mark for each recent tap: a dot that arrives, then a ring.
  const marks = [...$("taps").children];
  marks.forEach((mark) => (mark.style.opacity = "0"));
  const recent = state.taps
    .filter((tap) => t >= tap.t - 0.02 && t < tap.t + 0.75)
    .slice(-4);
  recent.forEach((tap, slot) => {
    const dot = marks[slot * 2];
    const ring = marks[slot * 2 + 1];
    const age = t - tap.t;
    const press = outCubic(span(age, 0, 0.14));
    const lift = span(age, 0.2, 0.42);
    dot.style.left = ring.style.left = `${tap.x}px`;
    dot.style.top = ring.style.top = `${tap.y}px`;
    dot.style.opacity = String(press * (1 - lift));
    dot.style.transform = `scale(${mix(1.5, 0.85, press)})`;
    const spread = outCubic(span(age, 0.16, 0.7));
    ring.style.opacity = String(span(age, 0.16, 0.22) * (1 - spread));
    ring.style.transform = `scale(${mix(0.8, 2.1, spread)})`;
  });
}

/* ── One frame ─────────────────────────────────────────────────────────── */

async function draw(t) {
  drawBackgrounds(t);
  drawMess(t);
  drawAdd(t);
  drawSplit(t);
  drawAssistant(t);
  drawSettle(t);
  drawYours(t);
  drawGo(t);
  await drawPhone(t);
}

window.film = { ready: load().then(() => draw(0)), draw };
