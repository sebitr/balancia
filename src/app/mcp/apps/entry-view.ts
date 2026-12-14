import "server-only";

/**
 * The entry card, linked from `balancia_add_expense` and
 * `balancia_record_repayment`: what was just written, where, by whom.
 *
 * The group, the amount, who paid (the payer's avatar in amber, the one role
 * that colour carries) and who shares it, from the tool's `structuredContent`
 * (`ADD_EXPENSE_OUTPUT`, `RECORD_REPAYMENT_OUTPUT`). Shares are quantities,
 * not balances, so they are drawn without a sign, in the foreground ink.
 *
 * ## Undo
 *
 * Offered only when the host says it will carry a call from the view to this
 * server (`hostCapabilities.serverTools`). Pressing it asks the host to call
 * `balancia_delete_entry` with the group and the entry from this very result
 * — no other tool, and nothing typed. That call is the host's own
 * `tools/call` on the same connection, so it meets the gate, the credential's
 * scope, the permission checks and, where the host can show one, the
 * server's confirmation question (`confirm.ts`), exactly as a call the model
 * made would. The view holds no credential and cannot write by any other
 * road: its policy refuses every network request.
 *
 * When the delete goes through, the view tells the model — where the host
 * accepts `ui/update-model-context` — so the conversation does not go on
 * believing in an entry that is gone. That sentence names ids, never text a
 * member typed, and stays in English: it is written for the model, not read
 * by the person.
 *
 * The words are the app's — the transaction screen's headings, the
 * transactions list's "Ben paid Ada" — and `ENTRY_MESSAGES` in `messages.ts`
 * for the few it has no equivalent of, in the host's language. The date is
 * written in the host's locale, as the figures are.
 */
export const ENTRY_SCRIPT = String.raw`
function plainAmount(text) {
  var amount = money(text);
  return amount ? amount.figure : String(text);
}

function day(iso) {
  var match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof iso === "string" ? iso : "");
  if (!match) return String(iso);
  try {
    return new Intl.DateTimeFormat(locale || lang, { dateStyle: "medium", timeZone: "UTC" })
      .format(new Date(Date.UTC(+match[1], +match[2] - 1, +match[3])));
  } catch (error) {
    return iso;
  }
}

function list(rows) {
  var ul = el("ul");
  rows.forEach(function (row) {
    ul.appendChild(row);
  });
  return ul;
}

function line(name, amountText, payer) {
  var row = el("li");
  row.appendChild(person(name, false, payer));
  var figure = el("span", payer ? "fig paid" : "fig");
  figure.appendChild(el("span", "", plainAmount(amountText)));
  row.appendChild(figure);
  return row;
}

function undoControl(entry, api) {
  var box = el("div", "row");
  var button = el("button", "", t("undo"));
  button.type = "button";
  var status = el("p", "sub");
  status.setAttribute("role", "status");
  box.appendChild(button);
  box.appendChild(status);

  button.addEventListener("click", function () {
    button.disabled = true;
    status.textContent = t("undoing");
    api
      .callTool("balancia_delete_entry", { group: entry.groupId, kind: entry.kind, id: entry.id })
      .then(function (result) {
        var deleted = result && !result.isError && result.structuredContent && result.structuredContent.deleted;
        if (deleted && deleted.id === entry.id) {
          box.removeChild(button);
          status.textContent = t("undone");
          api.tellModel(
            "The person pressed Undo on the Balancia card: the " + entry.kind + " " + entry.id +
            " was deleted from group " + entry.groupId + ". balancia_restore_entry puts it back."
          );
          return;
        }
        var said = result && result.content && result.content[0] && result.content[0].text;
        // What the server said is its own English, quoted after the view's words.
        status.textContent = t("notUndone") + (typeof said === "string" ? " " + said.slice(0, 200) : "");
        button.disabled = false;
      }, function () {
        status.textContent = t("notUndoneAsk");
        button.disabled = false;
      });
  });
  return box;
}

function render(data, api) {
  var created = data.created || {};
  var group = data.group || {};
  var repayment = created.kind === "repayment";

  var head = el("header");
  head.appendChild(el("p", "sub", t(repayment ? "repaymentRecordedIn" : "expenseAddedTo", { group: group.name })));
  root.appendChild(head);

  if (!created.amount) {
    root.appendChild(el("p", "empty", t("deletedAgain")));
    return;
  }

  head.appendChild(el("h1", "", repayment ? t("repayment") : created.description));
  var total = el("p", "total");
  total.appendChild(el("span", "big", plainAmount(created.amount)));
  total.appendChild(el("span", "sub", day(created.date)));
  head.appendChild(total);

  if (repayment) {
    var section = el("section");
    section.appendChild(el("h2", "", t("fromTo")));
    var row = el("li");
    var who = el("span", "who");
    who.appendChild(el("span", "av payer", initial(created.from)));
    who.appendChild(say("span", "line", "paidTo", { from: created.from, to: created.to }));
    row.appendChild(who);
    var figure = el("span", "fig paid");
    figure.appendChild(el("span", "", plainAmount(created.amount)));
    row.appendChild(figure);
    section.appendChild(list([row]));
    if (created.paymentMethod) section.appendChild(el("p", "sub", created.paymentMethod));
    root.appendChild(section);
  } else {
    var paid = el("section");
    paid.appendChild(el("h2", "", t("paidBy")));
    paid.appendChild(list((created.paidBy || []).map(function (payer) {
      return line(payer.member, payer.amount, true);
    })));
    root.appendChild(paid);

    var shared = el("section");
    shared.appendChild(el("h2", "", t("splitBetween")));
    shared.appendChild(list((created.sharedBy || []).map(function (sharer) {
      return line(sharer.member, sharer.owes, false);
    })));
    root.appendChild(shared);
  }

  if (api.canCallTools() && typeof group.id === "string" && typeof created.id === "string") {
    root.appendChild(undoControl({ groupId: group.id, id: created.id, kind: repayment ? "repayment" : "expense" }, api));
  }
}

start(render);
`;
