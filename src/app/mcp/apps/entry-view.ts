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
 * member typed.
 */
export const ENTRY_SCRIPT = String.raw`
function plainAmount(text) {
  var amount = money(text);
  return amount ? amount.figure : String(text);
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
  var button = el("button", "", "Undo");
  button.type = "button";
  var status = el("p", "sub");
  status.setAttribute("role", "status");
  box.appendChild(button);
  box.appendChild(status);

  button.addEventListener("click", function () {
    button.disabled = true;
    status.textContent = "Undoing…";
    api
      .callTool("balancia_delete_entry", { group: entry.groupId, kind: entry.kind, id: entry.id })
      .then(function (result) {
        var deleted = result && !result.isError && result.structuredContent && result.structuredContent.deleted;
        if (deleted && deleted.id === entry.id) {
          box.removeChild(button);
          status.textContent = "Undone. The assistant can put it back if that was a mistake.";
          api.tellModel(
            "The person pressed Undo on the Balancia card: the " + entry.kind + " " + entry.id +
            " was deleted from group " + entry.groupId + ". balancia_restore_entry puts it back."
          );
          return;
        }
        var said = result && result.content && result.content[0] && result.content[0].text;
        status.textContent = "Not undone. " + (typeof said === "string" ? said.slice(0, 200) : "");
        button.disabled = false;
      }, function () {
        status.textContent = "Not undone. Ask the assistant to delete it.";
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
  head.appendChild(el("p", "sub", (repayment ? "Repayment recorded in " : "Expense added to ") + group.name));
  root.appendChild(head);

  if (!created.amount) {
    root.appendChild(el("p", "empty", "It was deleted again straight after it was written."));
    return;
  }

  head.appendChild(el("h1", "", repayment ? "Repayment" : created.description));
  var total = el("p", "total");
  total.appendChild(el("span", "big", plainAmount(created.amount)));
  total.appendChild(el("span", "sub", created.date));
  head.appendChild(total);

  if (repayment) {
    var section = el("section");
    section.appendChild(el("h2", "", "Paid"));
    var row = el("li");
    var who = el("span", "who");
    who.appendChild(el("span", "av payer", initial(created.from)));
    var sentence = el("span", "line");
    sentence.appendChild(el("span", "name", created.from));
    sentence.appendChild(document.createTextNode(" paid "));
    sentence.appendChild(el("span", "name", created.to));
    who.appendChild(sentence);
    row.appendChild(who);
    var figure = el("span", "fig paid");
    figure.appendChild(el("span", "", plainAmount(created.amount)));
    row.appendChild(figure);
    section.appendChild(list([row]));
    if (created.paymentMethod) section.appendChild(el("p", "sub", created.paymentMethod));
    root.appendChild(section);
  } else {
    var paid = el("section");
    paid.appendChild(el("h2", "", "Paid by"));
    paid.appendChild(list((created.paidBy || []).map(function (payer) {
      return line(payer.member, payer.amount, true);
    })));
    root.appendChild(paid);

    var shared = el("section");
    shared.appendChild(el("h2", "", "Shared by"));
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
