import "server-only";

/**
 * The view's half of the MCP Apps conversation with its host, as a script.
 *
 * A view is an `iframe` the host draws in its conversation. It talks to the
 * host by `postMessage`, in JSON-RPC: it asks `ui/initialize`, is answered with
 * what the host can do and how it looks (`hostCapabilities`, `hostContext`),
 * says `ui/notifications/initialized`, and is then sent the tool's result
 * (`ui/notifications/tool-result`). That is the whole of what a view here
 * needs, so it is written out by hand rather than bundled from
 * `@modelcontextprotocol/ext-apps`: the SDK's `App` class is the same
 * exchange, and taking it would mean a bundler step for every view and
 * several times the bytes.
 *
 * It is a string rather than a module for the reason `bridge.ts` in
 * `src/lib/analytics/` gives: it runs in a document this server never sees
 * again, so nothing type-checks it, and `views.test.ts` runs this very string
 * against a stand-in host.
 *
 * What it guards:
 *
 *  - **Only the host is listened to.** A message counts only when its
 *    `source` is the window that framed this one. The origin is not checked
 *    because there is no one origin to check: a web host frames the view
 *    through a sandbox proxy on an address of its own choosing.
 *  - **The view can ask for exactly two things.** A tool call, and only when
 *    the host has said it proxies them (`hostCapabilities.serverTools`), and
 *    an update to what the model is told, only when the host accepts one.
 *    Anything the view writes goes through the host's own `tools/call`, so
 *    through the server's gate, its permission checks and the person's
 *    confirmation (`confirm.ts`) exactly as the model's calls do.
 *  - **Text is text.** `el` sets `textContent` and nothing else; there is no
 *    `innerHTML` in either view, and `views.test.ts` fails if one appears.
 *
 *  - **Every word is the reader's language's.** The document carries the
 *    view's messages for each shipped language (`MESSAGES`, from
 *    `messages.ts`) and the formatter for them (`FORMAT_SCRIPT`), both ahead
 *    of this script. The host's locale picks the language — in full or by its
 *    primary subtag, English otherwise — and a change of locale redraws.
 *    Figures keep the host's full locale, region and all.
 *
 * It exposes to the view that follows it, in the same function: `el`,
 * `person`, `initial`, `money`, `NBSP`, `root`, `t(id, values)`,
 * `say(tag, className, id, values)` and `start(render)`.
 * `render(data, api)` is called with the
 * tool's `structuredContent` — never the text block — whenever a result
 * arrives.
 */
export const BRIDGE_SCRIPT = String.raw`
var host = window.parent;
var nextId = 1;
var pending = {};
var caps = {};
var locale;
var lang = "en";
var root = document.getElementById("view");

function el(tag, className, text) {
  var node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = String(text);
  return node;
}

var NBSP = String.fromCharCode(160);

function parts(id, values) {
  var table = MESSAGES[lang] || MESSAGES.en;
  var message = Object.prototype.hasOwnProperty.call(table, id) ? table[id] : MESSAGES.en[id];
  return icuParts(message === undefined ? id : message, values || {}, lang, locale || lang);
}

// A message as a string, for textContent.
function t(id, values) {
  return parts(id, values).map(function (part) {
    return typeof part === "string" ? part : part.value;
  }).join("");
}

// A message as an element whose arguments are names: each its own span, as a
// text node like every other.
function say(tag, className, id, values) {
  var node = el(tag, className);
  parts(id, values).forEach(function (part) {
    node.appendChild(typeof part === "string" ? document.createTextNode(part) : el("span", "name", part.value));
  });
  return node;
}

function initial(name) {
  var first = Array.from(String(name).trim())[0];
  return first ? first.toUpperCase() : "?";
}

function person(name, isYou, payer) {
  var who = el("span", "who");
  who.appendChild(el("span", payer ? "av payer" : "av", initial(name)));
  who.appendChild(el("span", "name", name));
  if (isYou) who.appendChild(el("span", "you", t("you")));
  return who;
}

function send(message) {
  if (host && host !== window) host.postMessage(message, "*");
}

function request(method, params) {
  return new Promise(function (resolve, reject) {
    var id = nextId++;
    pending[id] = { resolve: resolve, reject: reject };
    send({ jsonrpc: "2.0", id: id, method: method, params: params });
  });
}

function notify(method, params) {
  send({ jsonrpc: "2.0", method: method, params: params || {} });
}

function applyContext(context) {
  if (!context || typeof context !== "object") return;
  if (context.theme === "light" || context.theme === "dark") {
    document.documentElement.setAttribute("data-theme", context.theme);
  }
  if (typeof context.locale === "string") {
    try {
      locale = Intl.getCanonicalLocales(context.locale)[0];
    } catch (error) {
      locale = undefined;
    }
    lang = chooseLanguage(locale, Object.keys(MESSAGES));
    document.documentElement.lang = lang;
  }
}

var AMOUNT = /^([+-]?)(\d+(?:\.\d+)?) ([A-Z]{3})$/;

function money(text) {
  var match = AMOUNT.exec(typeof text === "string" ? text : "");
  if (!match) return null;
  var figure;
  try {
    figure = new Intl.NumberFormat(locale, { style: "currency", currency: match[3] }).format(match[2]);
  } catch (error) {
    figure = match[2] + " " + match[3];
  }
  var zero = /^0+(?:\.0+)?$/.test(match[2]);
  return {
    tone: zero ? "neutral" : match[1] === "-" ? "negative" : match[1] === "+" ? "positive" : "plain",
    figure: figure,
    decimal: match[2],
    currency: match[3]
  };
}

var api = {
  canCallTools: function () {
    return !!caps.serverTools;
  },
  callTool: function (name, args) {
    if (!caps.serverTools) return Promise.reject(new Error("unsupported"));
    return request("tools/call", { name: name, arguments: args });
  },
  tellModel: function (text) {
    if (!caps.updateModelContext) return Promise.resolve();
    return request("ui/update-model-context", {
      content: [{ type: "text", text: text }]
    }).catch(function () {});
  }
};

var drawn = null;

function start(render) {
  function draw(result) {
    if (!result || typeof result !== "object") return;
    while (root.firstChild) root.removeChild(root.firstChild);
    var data = result.structuredContent;
    if (result.isError || !data || typeof data !== "object") {
      root.appendChild(el("p", "empty", t("nothingToShow")));
    } else {
      render(data, api);
    }
    drawn = result;
    reportSize();
  }

  window.addEventListener("message", function (event) {
    if (event.source !== host) return;
    var message = event.data;
    if (!message || message.jsonrpc !== "2.0") return;

    if (message.method === undefined && message.id !== undefined) {
      var waiting = pending[message.id];
      if (!waiting) return;
      delete pending[message.id];
      if (message.error) waiting.reject(message.error);
      else waiting.resolve(message.result);
      return;
    }

    switch (message.method) {
      case "ui/notifications/tool-result":
        draw(message.params);
        return;
      case "ui/notifications/host-context-changed":
        applyContext(message.params);
        if (drawn) draw(drawn);
        return;
      case "ui/resource-teardown":
      case "ping":
        send({ jsonrpc: "2.0", id: message.id, result: {} });
        return;
      default:
        if (message.id !== undefined) {
          send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
        }
    }
  });

  request("ui/initialize", {
    appInfo: { name: "balancia", version: "1" },
    appCapabilities: {},
    protocolVersion: "2026-01-26"
  }).then(function (result) {
    caps = (result && result.hostCapabilities) || {};
    applyContext(result && result.hostContext);
    notify("ui/notifications/initialized");
    if (drawn) draw(drawn);
  }, function () {});
}

var lastSize = "";
function reportSize() {
  // The page's own height, not the frame's: measured with the root sized to
  // its content, as the extension's SDK measures it, so a frame that is
  // already taller than the view does not report itself back.
  var html = document.documentElement;
  var before = html.style.height;
  html.style.height = "max-content";
  var box = html.getBoundingClientRect();
  html.style.height = before;
  var width = Math.ceil(box.width);
  var height = Math.ceil(box.height);
  var size = width + "x" + height;
  if (size === lastSize) return;
  lastSize = size;
  notify("ui/notifications/size-changed", { width: width, height: height });
}
if (typeof ResizeObserver === "function") {
  new ResizeObserver(reportSize).observe(document.body);
}
`;
