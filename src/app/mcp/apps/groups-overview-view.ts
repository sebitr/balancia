import "server-only";
import { TONE } from "@/components/money/balance-tone";
import { GROUP_ICON_COLORS } from "@/modules/groups/icons";
import { GROUP_GLYPHS } from "./glyphs";

/**
 * The groups overview, linked from `balancia_list_groups`: a card per group,
 * as the home screen lists them.
 *
 * Each card has the group's tile and name, a pill with the word the home
 * screen's row uses for where the reader stands ("You owe", "You are owed",
 * "Settled", "No expenses yet", "Archived"), the balance large and signed in
 * the tone's ink, and under a rule who it is settled with — "Mika owes you",
 * "You owe Clémence", each figure signed — or, for a settled group, how many
 * expenses it holds and what it spent, as the group screen says them.
 *
 * A group filed as owing that is also owed in another currency — which is
 * where one with no rate to net them lands — gets the home screen's neutral
 * heading, "Needs you", for its pill, never "You owe" over a green figure
 * (see the comment above that section in the dashboard). Wherever a card has
 * more than one figure, each carries its own word as well as its sign.
 *
 * Every word is the app's (`OVERVIEW_MESSAGES` in `messages.ts`), in the
 * host's language, and the figures take the host's locale. Colour never
 * carries the meaning alone: every figure has a sign, every pill is a word,
 * and the accent paints none of it.
 *
 * Opening a group from its card is not offered. The bridge can ask the host
 * to call a tool, but what comes back comes back to this frame, not as the
 * balances view; asking the conversation to do it would be a new capability.
 * The model already has every group's id, and the person can ask.
 */

const SIGN = { positive: TONE.positive.sign, negative: TONE.negative.sign };

export const OVERVIEW_SCRIPT = String.raw`
var SIGN = ${JSON.stringify(SIGN)};
var WORD = { positive: "wordOwed", negative: "wordOwes" };
var GLYPHS = ${JSON.stringify(GROUP_GLYPHS)};
var COLORS = ${JSON.stringify(GROUP_ICON_COLORS)};
var SVG = "http://www.w3.org/2000/svg";

function tile(group, quiet) {
  var glyph = typeof group.icon === "string" && Object.prototype.hasOwnProperty.call(GLYPHS, group.icon)
    ? GLYPHS[group.icon]
    : null;
  var color = COLORS.indexOf(group.iconColor) >= 0 ? group.iconColor : COLORS[0];
  var box = el("span", glyph && !quiet ? "tile " + color : "tile");
  box.setAttribute("aria-hidden", "true");
  if (!glyph) {
    box.textContent = initial(group.name);
    return box;
  }
  var svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  glyph.forEach(function (node) {
    var shape = typeof node === "string" ? ["path", { d: node }] : node;
    var part = document.createElementNS(SVG, shape[0]);
    Object.keys(shape[1]).forEach(function (name) {
      part.setAttribute(name, shape[1][name]);
    });
    svg.appendChild(part);
  });
  box.appendChild(svg);
  return box;
}

function signed(text) {
  var amount = money(text);
  if (!amount) return { tone: "", text: String(text) };
  if (amount.tone === "positive" || amount.tone === "negative") {
    return { tone: amount.tone, text: SIGN[amount.tone] + NBSP + amount.figure };
  }
  return { tone: "neutral", text: amount.figure };
}

function pillOf(group, tones) {
  if (group.status === "archived") return el("span", "pill", t("pillArchived"));
  if (group.status === "owes") {
    return tones.positive
      ? el("span", "pill", t("pillMixed"))
      : el("span", "pill negative", t("pillOwes"));
  }
  if (group.status === "owed") return el("span", "pill positive", t("pillOwed"));
  if (group.expenses === 0) return el("span", "pill", t("pillUnstarted"));
  return el("span", "pill", t("pillSettled"));
}

function settleRow(party) {
  var row = el("li");
  var shown = signed(party.balance);
  row.appendChild(say("span", "line", shown.tone === "positive" ? "owesYou" : "youOwePerson", { name: party.member }));
  row.appendChild(el("span", "fig " + shown.tone, shown.text));
  return row;
}

function card(group) {
  var balances = Array.isArray(group.balances) ? group.balances : [];
  var figures = balances.map(signed);
  var tones = {};
  figures.forEach(function (figure) {
    tones[figure.tone] = true;
  });
  // A settled tile drops its colour, as the home screen's does; one nobody
  // has recorded anything in has not finished anything, and keeps it.
  var quiet = group.status === "archived" || (group.status === "settled" && group.expenses !== 0);

  var box = el("article", "card");
  var head = el("div", "head");
  head.appendChild(tile(group, quiet));
  var title = el("div", "title");
  title.appendChild(el("h2", "gname", group.name));
  if (typeof group.members === "number") {
    title.appendChild(el("p", "sub", t("people", { count: group.members })));
  }
  head.appendChild(title);
  head.appendChild(pillOf(group, tones));
  box.appendChild(head);

  if (figures.length > 0) {
    var amounts = el("div", "amounts");
    figures.forEach(function (figure) {
      var line = el("p", "amount " + figure.tone);
      line.appendChild(el("span", "", figure.text));
      // One figure is said by the pill; several, each by its own word.
      if (figures.length > 1 && WORD[figure.tone]) {
        line.appendChild(el("span", "word", t(WORD[figure.tone])));
      }
      amounts.appendChild(line);
    });
    box.appendChild(amounts);
  }

  var rows = [];
  var parties = Array.isArray(group.settleWith) ? group.settleWith : [];
  parties.forEach(function (party) {
    rows.push(settleRow(party));
  });
  if (group.settleWithMore > 0) {
    rows.push(el("li", "sub", t("others", { count: group.settleWithMore })));
  }
  if (parties.length === 0 && typeof group.expenses === "number" && group.expenses > 0) {
    rows.push(el("li", "", t("expenses", { count: group.expenses })));
    (Array.isArray(group.totalSpent) ? group.totalSpent : []).forEach(function (spent) {
      var amount = money(spent);
      rows.push(el("li", "", t("spent", { amount: amount ? amount.figure : spent })));
    });
  }
  if (rows.length > 0) {
    var list = el("ul");
    rows.forEach(function (row) {
      list.appendChild(row);
    });
    box.appendChild(list);
  }
  return box;
}

function render(data) {
  root.className = "wide";
  root.appendChild(el("h1", "", t("title")));
  var groups = Array.isArray(data.groups) ? data.groups : [];
  if (groups.length === 0) {
    root.appendChild(el("p", "empty", t("empty")));
    return;
  }
  var grid = el("div", "cards");
  groups.forEach(function (group) {
    if (group && typeof group === "object") grid.appendChild(card(group));
  });
  root.appendChild(grid);
}

start(render);
`;
