import "server-only";
import { TONE } from "@/components/money/balance-tone";

/**
 * The group balances view, linked from `balancia_get_group`.
 *
 * Each member's balance in each currency, with its sign, its word and its
 * colour — the three cues of the Money pattern, so it reads in greyscale and to
 * a screen reader — then the repayments that would settle the currency, said
 * as sentences ("Ben pays you back"), as the settle-up screen says them. The
 * connected account carries the "you" pill, the one place the accent appears.
 *
 * A repayment that involves the reader is coloured by which way it goes for
 * them; one between two other people is in the neutral ink, as on the settle-
 * up screen. The signs are `TONE`'s and the words the app's
 * (`BALANCES_MESSAGES` in `messages.ts`), in the host's language.
 *
 * Everything comes from `structuredContent` (`GET_GROUP_OUTPUT`), which the
 * bridge hands to `render`; the view fetches nothing.
 */
export const BALANCES_SCRIPT = String.raw`
var SIGN = ${JSON.stringify({ positive: TONE.positive.sign, negative: TONE.negative.sign })};
var WORD = { positive: "getsBack", negative: "owes" };

function balanceFigure(text) {
  var amount = money(text);
  var figure = el("span", "fig");
  if (!amount) {
    figure.appendChild(el("span", "", text));
    return figure;
  }
  if (amount.tone === "neutral" || amount.tone === "plain") {
    figure.className = "fig neutral";
    figure.appendChild(el("span", "word", t("settledUp")));
    return figure;
  }
  figure.className = "fig " + amount.tone;
  figure.appendChild(el("span", "", SIGN[amount.tone] + NBSP + amount.figure));
  figure.appendChild(el("span", "word", t(WORD[amount.tone])));
  return figure;
}

function repaymentRow(transfer, youId) {
  var row = el("li");
  var fromYou = transfer.fromId === youId;
  var toYou = transfer.toId === youId;
  var sentence = el("span", "who");
  var text = fromYou
    ? say("span", "line", "youPayBack", { name: transfer.to })
    : toYou
      ? say("span", "line", "repaysYou", { name: transfer.from })
      : say("span", "line", "paysBack", { from: transfer.from, to: transfer.to });
  // The other party's initial: on the reader's own row theirs says nothing.
  sentence.appendChild(el("span", "av", initial(fromYou ? transfer.to : transfer.from)));
  sentence.appendChild(text);
  row.appendChild(sentence);

  var amount = money(transfer.amount);
  var shown = amount ? amount.figure : transfer.amount;
  var figure = el("span", "fig neutral");
  if (fromYou) {
    figure.className = "fig negative";
    figure.appendChild(el("span", "", SIGN.negative + NBSP + shown));
    figure.appendChild(el("span", "word", t("youOwe")));
  } else if (toYou) {
    figure.className = "fig positive";
    figure.appendChild(el("span", "", SIGN.positive + NBSP + shown));
    figure.appendChild(el("span", "word", t("youGetBack")));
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
    el("p", "sub", t("people", { count: members }) + (group.archived ? " · " + t("archived") : ""))
  );
  root.appendChild(head);

  var currencies = Array.isArray(group.currencies) ? group.currencies : [];
  if (currencies.length === 0) {
    root.appendChild(el("p", "empty", t("noExpenses")));
    return;
  }

  currencies.forEach(function (currency) {
    var several = currencies.length > 1;
    var section = el("section");
    section.appendChild(el("h2", "", several ? t("balancesIn", { currency: currency.currency }) : t("balances")));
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
    settle.appendChild(el("h2", "", several ? t("repaymentsIn", { currency: currency.currency }) : t("repayments")));
    var transfers = currency.repaymentsThatSettleIt || [];
    if (transfers.length === 0) {
      settle.appendChild(el("p", "empty", t("allSettled")));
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
