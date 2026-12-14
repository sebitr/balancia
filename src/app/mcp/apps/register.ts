import "server-only";
import {
  CLIENT_CAPABILITIES_META_KEY,
  PROTOCOL_VERSION_META_KEY,
  type ServerContext,
  type ServerExtension,
} from "@modelcontextprotocol/server";
import type { Principal } from "@/modules/agent-access/principal";
import { BALANCES_HTML, ENTRY_HTML, OVERVIEW_HTML } from "./html";

/**
 * Views for the hosts that can draw them: MCP Apps.
 *
 * MCP Apps (`io.modelcontextprotocol/ui`) lets a tool name a `ui://` resource
 * — an HTML document — that a host which supports the extension draws in a
 * sandboxed frame beside the tool's result, and hands that result to. Three
 * here: a card per group for `balancia_list_groups`, the group's balances for
 * `balancia_get_group`, and a card for what was just written by
 * `balancia_add_expense` and `balancia_record_repayment`.
 *
 * What it changes for a host that does not draw views is nothing. The tools'
 * results are exactly what they were — the view reads the same
 * `structuredContent` every client gets — and the only additions are a link
 * in a tool's `_meta`, which a client that does not know the key ignores, and
 * the resources.
 *
 * ## Where a view is offered
 *
 * The 2026-07-28 revision says an extension is used only where both sides say
 * they support it, and that otherwise the party that does reverts to the core
 * protocol. A client of that revision states its capabilities on every
 * request, so it is shown the links and the resources only if it lists this
 * extension with the HTML profile; otherwise `tools/list` comes back without
 * them and `resources/list` without the views (`hostDrawsViews`).
 *
 * A client of the 2025 revisions stated its capabilities once, in an
 * `initialize` this stateless server answered on another request and has
 * forgotten. It is given the links: they are metadata it ignores if it does
 * not know them, and a 2025 host that does draw views would otherwise get
 * none. That is a decision, and it is one line in `hostDrawsViews`.
 *
 * A read-only credential gets the overview and the balances view and not the
 * entry card, which only the write tools link to and which it would never be
 * shown.
 *
 * ## The sandbox
 *
 * A view declares no origin at all (`csp` below): it may not fetch, connect,
 * load a font or frame anything, and its own document says the same again
 * (`html.ts`). Everything it shows comes from the tool result the host hands
 * it. Its one way to act is to ask the host to call a tool, which the host
 * sends down this same connection — see `entry-view.ts`.
 */

export const UI_EXTENSION = "io.modelcontextprotocol/ui";
export const VIEW_MIME_TYPE = "text/html;profile=mcp-app";

export const BALANCES_VIEW_URI = "ui://balancia/group-balances.html";
export const ENTRY_VIEW_URI = "ui://balancia/entry-card.html";
export const OVERVIEW_VIEW_URI = "ui://balancia/groups-overview.html";

/**
 * A tool's link to its view, for the tool's `_meta`.
 *
 * `ui.resourceUri` is the specification's key. The flat `ui/resourceUri` is
 * the deprecated one, still read by hosts built before it moved; the
 * extension's own SDK writes both, and so does this.
 */
export function viewLink(uri: string): Record<string, unknown> {
  return { ui: { resourceUri: uri }, "ui/resourceUri": uri };
}

/** What a view resource says about itself: no origin, and a frame drawn. */
const VIEW_META = {
  ui: {
    csp: {
      connectDomains: [],
      resourceDomains: [],
      frameDomains: [],
      baseUriDomains: [],
    },
    prefersBorder: true,
  },
};

/**
 * Whether the client on this request draws views.
 *
 * On the 2026-07-28 revision, when it says so: the extension listed with the
 * HTML profile. On a 2025 revision there is nothing on the request to read,
 * and the links are given anyway (see above).
 */
export function hostDrawsViews(ctx: ServerContext): boolean {
  const envelope = ctx.mcpReq.envelope as Record<string, unknown> | undefined;
  const version = envelope?.[PROTOCOL_VERSION_META_KEY];
  if (typeof version !== "string") return true;
  const capabilities = envelope?.[CLIENT_CAPABILITIES_META_KEY] as
    | { extensions?: Record<string, { mimeTypes?: unknown } | undefined> }
    | undefined;
  const mimeTypes = capabilities?.extensions?.[UI_EXTENSION]?.mimeTypes;
  return Array.isArray(mimeTypes) && mimeTypes.includes(VIEW_MIME_TYPE);
}

type Listed = { _meta?: Record<string, unknown> } & Record<string, unknown>;

/** A tool as `tools/list` would describe it without this extension. */
function withoutLink(tool: Listed): Listed {
  const meta = tool._meta;
  if (!meta || !("ui" in meta || "ui/resourceUri" in meta)) return tool;
  const { ui: _ui, "ui/resourceUri": _flat, ...rest } = meta;
  void _ui;
  void _flat;
  const { _meta: _dropped, ...bare } = tool;
  void _dropped;
  return Object.keys(rest).length > 0 ? { ...bare, _meta: rest } : bare;
}

/**
 * The extension, for `McpServer`'s `extensions`: it advertises itself under
 * `capabilities.extensions`, registers the views the credential may use, and
 * takes the links back out for a client that does not draw them.
 */
export function viewsExtension(principal: Principal): ServerExtension {
  return {
    id: UI_EXTENSION,
    setup(ctx) {
      const views = [
        {
          name: "groups-overview",
          uri: OVERVIEW_VIEW_URI,
          title: "Your groups",
          description:
            "A card per group: where the account stands, with its sign and word, and whom it would settle with, drawn from balancia_list_groups' result.",
          html: OVERVIEW_HTML,
        },
        {
          name: "group-balances",
          uri: BALANCES_VIEW_URI,
          title: "Group balances",
          description:
            "Every member's balance per currency and the repayments that would settle the group, drawn from balancia_get_group's result.",
          html: BALANCES_HTML,
        },
        ...(principal.scope === "write"
          ? [
              {
                name: "entry-card",
                uri: ENTRY_VIEW_URI,
                title: "Entry",
                description:
                  "What balancia_add_expense or balancia_record_repayment just recorded, with Undo where the host can call tools.",
                html: ENTRY_HTML,
              },
            ]
          : []),
      ];

      for (const view of views) {
        ctx.mcp.registerResource(
          view.name,
          view.uri,
          {
            title: view.title,
            description: view.description,
            mimeType: VIEW_MIME_TYPE,
            _meta: VIEW_META,
          },
          (uri) => ({
            contents: [
              {
                uri: uri.href,
                mimeType: VIEW_MIME_TYPE,
                text: view.html,
                _meta: VIEW_META,
              },
            ],
          }),
        );
      }

      ctx.use("tools/list", async (request, context, next) => {
        const result = await next(request, context);
        if (hostDrawsViews(context)) return result;
        const tools = (result as { tools?: Listed[] }).tools;
        return Array.isArray(tools)
          ? { ...result, tools: tools.map(withoutLink) }
          : result;
      });

      ctx.use("resources/list", async (request, context, next) => {
        const result = await next(request, context);
        if (hostDrawsViews(context)) return result;
        const resources = (result as { resources?: { uri?: string }[] })
          .resources;
        return Array.isArray(resources)
          ? {
              ...result,
              resources: resources.filter(
                (resource) => !resource.uri?.startsWith("ui://"),
              ),
            }
          : result;
      });
    },
  };
}
