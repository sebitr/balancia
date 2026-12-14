import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { toAuthInfo, type Principal } from "@/modules/agent-access/principal";
import { accentTokens, DEFAULT_ACCENT } from "@/modules/profile/accent";
import { createBalanciaServer } from "../server";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { GROUP_ICON_GLYPHS } from "@/components/groups/group-icon";
import { GROUP_ICON_COLORS, GROUP_ICONS } from "@/modules/groups/icons";
import { GROUP_GLYPHS } from "./glyphs";
import { BALANCES_HTML, ENTRY_HTML, OVERVIEW_HTML } from "./html";
import {
  BALANCES_VIEW_URI,
  ENTRY_VIEW_URI,
  OVERVIEW_VIEW_URI,
  UI_EXTENSION,
  VIEW_MIME_TYPE,
} from "./register";
import {
  DARK,
  DARK_MORE,
  LIGHT,
  LIGHT_MORE,
  OVERVIEW_CSS,
  VIEW_CSS,
} from "./theme";

/**
 * MCP Apps as a client meets it: the links on the tools, the views as
 * resources, and what a client that does not draw views is shown instead —
 * through the real SDK handler, as `server.test.ts` drives it. No database:
 * none of this depends on one.
 */

const ORIGIN = "https://balancia.example";

function principal(scope: "read" | "write"): Principal {
  return {
    kind: "grant",
    credentialId: "11111111-1111-4111-8111-111111111111",
    userId: "22222222-2222-4222-8222-222222222222",
    email: "ada@example.com",
    name: "Ada",
    scope,
    groupId: null,
    label: "Claude",
    expiresAt: new Date("2030-01-01T00:00:00Z"),
  };
}

const handler = createMcpHandler(createBalanciaServer, {
  legacy: "stateless",
  responseMode: "auto",
});

interface RpcResult {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function messageOf(response: Response): Promise<RpcResult> {
  const text = await response.text();
  const data = text.trimStart().startsWith("{")
    ? text
    : (text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "{}");
  return JSON.parse(data) as RpcResult;
}

const DRAWS_VIEWS = {
  extensions: { [UI_EXTENSION]: { mimeTypes: [VIEW_MIME_TYPE] } },
};

/** A 2026-07-28 client with the capabilities it states on every request. */
async function modernCall(
  who: Principal,
  method: string,
  params: Record<string, unknown> = {},
  capabilities: Record<string, unknown> = DRAWS_VIEWS,
): Promise<RpcResult> {
  const response = await handler.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": method,
        // The 2026 revision repeats a read's address in a header.
        ...(typeof params.uri === "string" ? { "Mcp-Name": params.uri } : {}),
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method,
        params: {
          ...params,
          _meta: {
            "io.modelcontextprotocol/protocolVersion": "2026-07-28",
            "io.modelcontextprotocol/clientCapabilities": capabilities,
            "io.modelcontextprotocol/clientInfo": {
              name: "test",
              version: "0",
            },
          },
        },
      }),
    }),
    { authInfo: toAuthInfo(who, ORIGIN) },
  );
  return messageOf(response);
}

async function legacyCall(
  who: Principal,
  method: string,
  params: Record<string, unknown> = {},
): Promise<RpcResult> {
  const response = await handler.fetch(
    new Request(`${ORIGIN}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    }),
    { authInfo: toAuthInfo(who, ORIGIN) },
  );
  return messageOf(response);
}

interface Tool {
  name: string;
  _meta?: Record<string, unknown>;
}
interface Resource {
  uri: string;
  mimeType?: string;
  _meta?: { ui?: { csp?: Record<string, unknown[]> } };
}

const linkOf = (tool: Tool | undefined) =>
  (tool?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;

async function tools(call: Promise<RpcResult>): Promise<Map<string, Tool>> {
  const message = await call;
  expect(message.error).toBeUndefined();
  const list = (message.result?.tools ?? []) as Tool[];
  return new Map(list.map((tool) => [tool.name, tool]));
}

const LINKED = {
  balancia_list_groups: OVERVIEW_VIEW_URI,
  balancia_get_group: BALANCES_VIEW_URI,
  balancia_add_expense: ENTRY_VIEW_URI,
  balancia_record_repayment: ENTRY_VIEW_URI,
};

describe("the links from a tool to its view", () => {
  it("are on the four tools that have one, for a client that draws views", async () => {
    const listed = await tools(modernCall(principal("write"), "tools/list"));
    for (const [name, tool] of listed) {
      const expected = LINKED[name as keyof typeof LINKED];
      expect(linkOf(tool), name).toBe(expected);
      // The deprecated flat key, which hosts built before it moved still read.
      expect(tool._meta?.["ui/resourceUri"], name).toBe(expected);
    }
  });

  it("are not shown to a 2026 client that does not say it draws views", async () => {
    for (const capabilities of [
      {},
      { extensions: { [UI_EXTENSION]: { mimeTypes: ["text/plain"] } } },
      { extensions: { "com.example/other": {} } },
    ]) {
      const listed = await tools(
        modernCall(principal("write"), "tools/list", {}, capabilities),
      );
      for (const [name, tool] of listed) {
        expect(tool._meta?.ui, name).toBeUndefined();
        expect(tool._meta?.["ui/resourceUri"], name).toBeUndefined();
      }
    }
  });

  it("are given to a 2025-era client, which said what it supports on a request this server never saw", async () => {
    const listed = await tools(legacyCall(principal("write"), "tools/list"));
    expect(linkOf(listed.get("balancia_list_groups"))).toBe(OVERVIEW_VIEW_URI);
    expect(linkOf(listed.get("balancia_get_group"))).toBe(BALANCES_VIEW_URI);
    expect(linkOf(listed.get("balancia_add_expense"))).toBe(ENTRY_VIEW_URI);
  });

  it("only ever name the overview and the balances view to a read-only credential", async () => {
    const listed = await tools(modernCall(principal("read"), "tools/list"));
    const linked = [...listed.values()].map(linkOf).filter(Boolean);
    expect(linked.sort()).toEqual(
      [OVERVIEW_VIEW_URI, BALANCES_VIEW_URI].sort(),
    );
  });

  it("tell the model, in words every client is shown, that the list and the group are cards", async () => {
    for (const capabilities of [DRAWS_VIEWS, {}]) {
      const listed = await tools(
        modernCall(principal("read"), "tools/list", {}, capabilities),
      );
      for (const name of ["balancia_list_groups", "balancia_get_group"]) {
        const description = (listed.get(name) as { description?: string })
          ?.description;
        expect(description, name).toMatch(/MCP Apps views/);
        expect(description, name).toMatch(/as a card/);
      }
    }
  });
});

describe("the views as resources", () => {
  async function resources(who: Principal, capabilities = DRAWS_VIEWS) {
    const message = await modernCall(who, "resources/list", {}, capabilities);
    expect(message.error).toBeUndefined();
    return (message.result?.resources ?? []) as Resource[];
  }

  it("lists all three to a write credential, with the extension's mime type", async () => {
    const listed = await resources(principal("write"));
    expect(listed.map((resource) => resource.uri).sort()).toEqual(
      [ENTRY_VIEW_URI, BALANCES_VIEW_URI, OVERVIEW_VIEW_URI].sort(),
    );
    for (const resource of listed) {
      expect(resource.mimeType).toBe("text/html;profile=mcp-app");
    }
  });

  it("lists the overview and the balances view to a read-only credential", async () => {
    const listed = await resources(principal("read"));
    expect(listed.map((resource) => resource.uri).sort()).toEqual(
      [BALANCES_VIEW_URI, OVERVIEW_VIEW_URI].sort(),
    );
  });

  it("lists none to a client that does not draw views", async () => {
    expect(
      await resources(principal("write"), {} as typeof DRAWS_VIEWS),
    ).toEqual([]);
  });

  it.each([
    [BALANCES_VIEW_URI, BALANCES_HTML, "write"],
    [ENTRY_VIEW_URI, ENTRY_HTML, "write"],
    [OVERVIEW_VIEW_URI, OVERVIEW_HTML, "write"],
    [OVERVIEW_VIEW_URI, OVERVIEW_HTML, "read"],
  ] as const)(
    "reads %s as the document, declaring no origin (%s)",
    async (uri, html, scope) => {
      const message = await modernCall(principal(scope), "resources/read", {
        uri,
      });
      expect(message.error).toBeUndefined();
      const [content, ...rest] = (message.result?.contents ??
        []) as (Resource & {
        text?: string;
      })[];
      expect(rest).toEqual([]);
      expect(content?.uri).toBe(uri);
      expect(content?.mimeType).toBe(VIEW_MIME_TYPE);
      expect(content?.text).toBe(html);
      const csp = content?._meta?.ui?.csp ?? {};
      for (const domains of Object.values(csp)) expect(domains).toEqual([]);
    },
  );

  it("does not give the entry card to a read-only credential", async () => {
    const message = await modernCall(principal("read"), "resources/read", {
      uri: ENTRY_VIEW_URI,
    });
    expect(message.result?.contents).toBeUndefined();
    expect(message.error?.message).toMatch(/not found/i);
  });
});

describe("what the server says it supports", () => {
  it("names the extension in server/discover and in a 2025 initialize", async () => {
    const discovered = await modernCall(principal("read"), "server/discover");
    expect(
      (discovered.result?.capabilities as { extensions?: object })?.extensions,
    ).toHaveProperty([UI_EXTENSION]);

    const initialized = await legacyCall(principal("read"), "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(
      (initialized.result?.capabilities as { extensions?: object })?.extensions,
    ).toHaveProperty([UI_EXTENSION]);
  });
});

describe("the documents", () => {
  it.each([
    ["balances", BALANCES_HTML],
    ["entry", ENTRY_HTML],
    ["overview", OVERVIEW_HTML],
  ])("%s names no address of any kind", (_name, source) => {
    // The SVG namespace is a name, not an address: `createElementNS` needs it
    // to draw the overview's tiles, and nothing ever fetches it.
    const html = source.replaceAll('"http://www.w3.org/2000/svg"', '""');
    expect(html).not.toMatch(/https?:/i);
    expect(html).not.toMatch(/\/\/[a-z0-9]/i);
    expect(html).not.toMatch(/\b(src|href|action|srcset)\s*=/i);
    expect(html).not.toMatch(/url\(|@import/i);
  });

  it.each([
    ["balances", BALANCES_HTML],
    ["entry", ENTRY_HTML],
    ["overview", OVERVIEW_HTML],
  ])(
    "%s carries its own policy, fetching nothing and running only itself",
    (_name, html) => {
      const policy =
        /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(
          html,
        )?.[1];
      expect(policy).toBeDefined();
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("connect-src 'none'");
      expect(policy).toMatch(/script-src 'sha256-[A-Za-z0-9+/=]+'(;|$)/);
      expect(policy).toMatch(/style-src 'sha256-[A-Za-z0-9+/=]+'(;|$)/);
      expect(policy).not.toContain("unsafe-inline");
      expect(policy).not.toContain("unsafe-eval");
    },
  );

  it.each([
    ["balances", BALANCES_HTML],
    ["entry", ENTRY_HTML],
    ["overview", OVERVIEW_HTML],
  ])("%s never turns text into markup", (_name, html) => {
    expect(html).not.toMatch(
      /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|\beval\(|new Function/,
    );
  });

  it("is small: a few kilobytes each", () => {
    // About five of each are the words in every shipped language and the
    // formatter that reads them (`messages.ts`).
    expect(new TextEncoder().encode(BALANCES_HTML).length).toBeLessThan(21_000);
    expect(new TextEncoder().encode(ENTRY_HTML).length).toBeLessThan(22_000);
    // Four of it are the fifteen group icons, drawn rather than loaded.
    expect(new TextEncoder().encode(OVERVIEW_HTML).length).toBeLessThan(28_000);
  });

  /*
   * The overview draws the group icons from a table of their shapes. They are
   * the app's Lucide glyphs, copied; rendered here, the way the app renders
   * them, so a glyph redrawn upstream or added to the catalogue fails.
   */
  it.each(GROUP_ICONS)("draws the %s icon exactly as the app does", (icon) => {
    const markup = renderToStaticMarkup(createElement(GROUP_ICON_GLYPHS[icon]));
    const inner = markup.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
    const shapes = [...inner.matchAll(/<([a-z]+)\b([^>]*)>/g)].map(
      ([, tag, attributes]) => {
        const found: Record<string, string> = {};
        for (const [, name, value] of attributes!.matchAll(
          /([a-z-]+)="([^"]*)"/g,
        )) {
          found[name!] = value!;
        }
        return tag === "path" && Object.keys(found).length === 1
          ? found.d
          : [tag, found];
      },
    );
    expect(shapes.length).toBeGreaterThan(0);
    expect(GROUP_GLYPHS[icon]).toEqual(shapes);
  });
});

/**
 * The colours are the app's literals, copied: a view cannot load
 * `globals.css`. Held to it here, so a change there that is not made here
 * fails rather than drifting — the money colours above all.
 */
describe("the colours", () => {
  const CSS = readFileSync(
    new URL("../../globals.css", import.meta.url),
    "utf8",
  );

  /** One selector's declarations, counting braces (`token-contrast.test.ts`). */
  function block(selector: string): Map<string, string> {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const opening = new RegExp(`^[ \\t]*${escaped} \\{`, "m").exec(CSS);
    if (!opening) throw new Error(`no ${selector} block in globals.css`);
    let depth = 0;
    let end = opening.index;
    for (let i = opening.index; i < CSS.length; i += 1) {
      if (CSS[i] === "{") depth += 1;
      else if (CSS[i] === "}" && --depth === 0) {
        end = i;
        break;
      }
    }
    const found = new Map<string, string>();
    for (const [, name, value] of CSS.slice(opening.index, end).matchAll(
      /^\s*--([a-z0-9-]+):\s*([^;]+);/gim,
    )) {
      if (!found.has(name!)) found.set(name!, value!.trim());
    }
    return found;
  }

  it.each([
    [":root", LIGHT],
    [".dark", DARK],
    [":root:not(.dark)", LIGHT_MORE],
    [":root.dark", DARK_MORE],
  ] as const)("match %s in globals.css", (selector, tokens) => {
    const declared = block(selector);
    for (const [name, value] of Object.entries(tokens)) {
      expect(value, `--${name}`).toBe(declared.get(name));
    }
  });

  it("give every group icon colour a tile, in both themes", () => {
    for (const color of GROUP_ICON_COLORS) {
      expect(LIGHT[`group-accent-${color}`], color).toBeDefined();
      expect(DARK[`group-accent-${color}`], color).toBeDefined();
      expect(OVERVIEW_CSS).toContain(`.tile.${color}{`);
    }
  });

  it("paint the accent the app's default is painted with, and only the accent", () => {
    const plum = accentTokens(DEFAULT_ACCENT);
    const fill = plum["--primary"];
    expect(VIEW_CSS).toContain(`--primary:light-dark(${fill},${fill})`);
    expect(VIEW_CSS).not.toContain("undefined");
    // The accent is the pill and the button's ring; a figure is never it.
    for (const rule of OVERVIEW_CSS.split("}")) {
      if (/\.(positive|negative|neutral|paid|fig|amount|pill)\b/.test(rule)) {
        expect(rule).not.toContain("--primary");
      }
    }
  });
});
