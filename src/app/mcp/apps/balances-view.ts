import "server-only";
import { BALANCE_WORDS } from "./theme";

/**
 * The group balances view, linked from `balancia_get_group`.
 *
 * Each member's balance in each currency, with its sign, its word and its
 * colour — the three cues of the Money pattern, so it reads in greyscale and to
 * a screen reader — then the repayments that would settle the currency, said
 * as sentences ("Ben pays Ada"), as the settle-up screen says them. The
 * connected account carries the "you" pill, the one place the accent appears.
 *
 * A repayment that involves the reader is coloured by which way it goes for
 * them; one between two other people is in the neutral ink, as on the settle-
 * up screen. The words are the app's (`BALANCE_WORDS`), baked in when the
 * page is built, so the script holds no copy of its own to drift.
 *
 * Everything comes from `structuredContent` (`GET_GROUP_OUTPUT`), which the
 * bridge hands to `render`; the view fetches nothing.
 */
export const BALANCES_SCRIPT = String.raw`
var WORDS = ${JSON.stringify(BALANCE_WORDS)};

function balanceFigure(text) {
  var amount = money(text);
  var figure = el("span", "fig");
  if (!amount) {
    figure.appendChild(el("span", "", text));
    return figure;
  }
  if (amount.tone === "neutral" || amount.tone === "plain") {
    figure.className = "fig neutral";
    figure.appendChild(el("span", "word", WORDS.neutral.word));
    return figure;
  }
  var tone = WORDS[amount.tone];
  figure.className = "fig " + amount.tone;
  figure.appendChild(el("span", "", tone.sign + NBSP + amount.figure));
  figure.appendChild(el("span", "word", tone.word));
  return figure;
}

function repaymentRow(transfer, youId) {
  var row = el("li");
  var fromYou = transfer.fromId === youId;
  var toYou = transfer.toId === youId;
  var sentence = el("span", "who");
  var text = el("span", "line");
  text.appendChild(el("span", "name", fromYou ? "You" : transfer.from));
  text.appendChild(document.createTextNode(fromYou ? " pay " : " pays "));
  text.appendChild(el("span", "name", toYou ? "you" : transfer.to));
  sentence.appendChild(el("span", "av", initial(fromYou ? "You" : transfer.from)));
  sentence.appendChild(text);
  row.appendChild(sentence);

  var amount = money(transfer.amount);
  var shown = amount ? amount.figure : transfer.amount;
  var figure = el("span", "fig neutral");
  if (fromYou) {
    figure.className = "fig negative";
    figure.appendChild(el("span", "", WORDS.negative.sign + NBSP + shown));
    figure.appendChild(el("span", "word", "you pay"));
  } else if (toYou) {
    figure.className = "fig positive";
    figure.appendChild(el("span", "", WORDS.positive.sign + NBSP + shown));
    figure.appendChild(el("span", "word", "you get back"));
  } else {
    figure.appendChild(el("span", "", shown));
  }
  row.appendChild(figure);
  return row;
}

function render(group) {
  var youId = group.you && group.you.memberId;
  var head = el("header");
  head.appendChild(el("h1", "", group.name));
  var members = Array.isArray(group.members) ? group.members.length : 0;
  head.appendChild(
    el("p", "sub", members + (members === 1 ? " member" : " members") + (group.archived ? " · archived" : ""))
  );
  root.appendChild(head);

  var currencies = Array.isArray(group.currencies) ? group.currencies : [];
  if (currencies.length === 0) {
    root.appendChild(el("p", "empty", "Nothing has been spent in this group yet."));
    return;
  }

  currencies.forEach(function (currency) {
    var several = currencies.length > 1;
    var section = el("section");
    section.appendChild(el("h2", "", several ? "Balances in " + currency.currency : "Balances"));
    var list = el("ul");
    (currency.balances || []).forEach(function (line) {
      var row = el("li");
      row.appendChild(person(line.member, line.isYou === true, false));
      row.appendChild(balanceFigure(line.balance));
      list.appendChild(row);
    });
    section.appendChild(list);
    root.appendChild(section);

    var settle = el("section");
    settle.appendChild(el("h2", "", several ? "To settle " + currency.currency : "To settle up"));
    var transfers = currency.repaymentsThatSettleIt || [];
    if (transfers.length === 0) {
      settle.appendChild(el("p", "empty", "Everyone is settled up."));
    } else {
      var plan = el("ul");
      transfers.forEach(function (transfer) {
        plan.appendChild(repaymentRow(transfer, youId));
      });
      settle.appendChild(plan);
    }
    root.appendChild(settle);
  });
}

start(render);
`;
