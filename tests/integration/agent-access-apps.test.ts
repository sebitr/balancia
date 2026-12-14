import { IntlMessageFormat } from "intl-messageformat";
import { describe, expect, it, vi } from "vitest";
import { createApiToken } from "@/modules/api-tokens/service";
import {
  addTestParticipant,
  createTestGroup,
  createTestUser,
} from "../helpers/factories";
import en from "../../messages/en.json";

/**
 * MCP Apps through the real `/mcp` route: the gate in front, the SDK's
 * handler, a credential from the database.
 *
 * The views are resources like any other, so they are behind the same door:
 * listed and read with a credential, refused without one, and the entry card
 * never given to a credential that cannot write. And a client that does not
 * draw views is answered exactly as it was before they existed — the tool's
 * result is the same whoever asks.
 */

vi.mock("next-intl/server", () => ({
  getLocale: async () => "en",
  getTranslations: async (namespace: string) => {
    const messages = (en as unknown as Record<string, Record<string, string>>)[
      namespace
    ];
    return (key: string, values?: Record<string, unknown>) =>
      new IntlMessageFormat(messages[key] ?? key, "en").format(
        values,
      ) as string;
  },
}));

vi.mock("@/i18n/preferences", async () => {
  const { createDateFormatter } = await import("@/i18n/format");
  return {
    getDateFormatter: async () =>
      createDateFormatter({
        dateFormat: "auto",
        formatLocale: "en",
        timeZone: "UTC",
      }),
  };
});

vi.mock("@/lib/security/actor", () => ({
  getCurrentUser: async () => null,
  getCurrentActor: async () => null,
  getClientIp: async () => "127.0.0.1",
}));

const mcp = await import("@/app/mcp/route");
const {
  BALANCES_VIEW_URI,
  ENTRY_VIEW_URI,
  OVERVIEW_VIEW_URI,
  UI_EXTENSION,
  VIEW_MIME_TYPE,
} = await import("@/app/mcp/apps/register");
const { BALANCES_HTML, OVERVIEW_HTML } = await import("@/app/mcp/apps/html");

const ORIGIN = "http://localhost:3000";

interface Rpc {
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function messageOf(response: Response): Promise<Rpc> {
  const text = await response.text();
  const data = text.trimStart().startsWith("{")
    ? text
    : (text
        .split("\n")
        .find((line) => line.startsWith("data:"))
        ?.slice(5) ?? "{}");
  return JSON.parse(data) as Rpc;
}

type Client = "draws views" | "does not" | "2025";

function request(
  token: string | null,
  method: string,
  params: Record<string, unknown>,
  client: Client,
): Request {
  const modern = client !== "2025";
  const name =
    typeof params.uri === "string"
      ? params.uri
      : typeof params.name === "string"
        ? params.name
        : undefined;
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(modern
        ? {
            "MCP-Protocol-Version": "2026-07-28",
            "Mcp-Method": method,
            ...(name ? { "Mcp-Name": name } : {}),
          }
        : {}),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method,
      params: modern
        ? {
            ...params,
            _meta: {
              "io.modelcontextprotocol/protocolVersion": "2026-07-28",
              "io.modelcontextprotocol/clientCapabilities":
                client === "draws views"
                  ? {
                      extensions: {
                        [UI_EXTENSION]: { mimeTypes: [VIEW_MIME_TYPE] },
                      },
                    }
                  : {},
              "io.modelcontextprotocol/clientInfo": {
                name: "test",
                version: "0",
              },
            },
          }
        : params,
    }),
  });
}

async function rpc(
  token: string | null,
  method: string,
  params: Record<string, unknown> = {},
  client: Client = "draws views",
): Promise<Rpc> {
  return messageOf(await mcp.POST(request(token, method, params, client)));
}

async function world() {
  const ada = await createTestUser({ name: "Ada" });
  const flat = await createTestGroup(ada, {
    name: "Flat",
    baseCurrency: "EUR",
  });
  await addTestParticipant(flat.groupId, "Marta");
  const reader = await createApiToken(ada.userId, {
    name: "reads",
    scope: "read",
  });
  const writer = await createApiToken(ada.userId, {
    name: "writes",
    scope: "write",
  });
  return { flat, read: reader.token, write: writer.token };
}

const urisOf = (message: Rpc) =>
  ((message.result?.resources ?? []) as { uri: string }[])
    .map((resource) => resource.uri)
    .sort();

describe("the views at /mcp", () => {
  it("are listed to a credential: the entry card only to one that writes", async () => {
    const w = await world();
    expect(urisOf(await rpc(w.read, "resources/list"))).toEqual(
      [BALANCES_VIEW_URI, OVERVIEW_VIEW_URI].sort(),
    );
    expect(urisOf(await rpc(w.write, "resources/list"))).toEqual(
      [BALANCES_VIEW_URI, ENTRY_VIEW_URI, OVERVIEW_VIEW_URI].sort(),
    );
    // A 2025-era client cannot say, so it is given them.
    expect(urisOf(await rpc(w.read, "resources/list", {}, "2025"))).toEqual(
      [BALANCES_VIEW_URI, OVERVIEW_VIEW_URI].sort(),
    );
    // A 2026 client that does not draw views is not.
    expect(
      urisOf(await rpc(w.write, "resources/list", {}, "does not")),
    ).toEqual([]);
  });

  it("are read with a credential, as the extension's HTML", async () => {
    const w = await world();
    const message = await rpc(w.read, "resources/read", {
      uri: BALANCES_VIEW_URI,
    });
    expect(message.error).toBeUndefined();
    const [content] = message.result?.contents as {
      uri: string;
      mimeType: string;
      text: string;
    }[];
    expect(content).toMatchObject({
      uri: BALANCES_VIEW_URI,
      mimeType: "text/html;profile=mcp-app",
    });
    expect(content!.text).toBe(BALANCES_HTML);

    const overview = await rpc(w.read, "resources/read", {
      uri: OVERVIEW_VIEW_URI,
    });
    expect(overview.error).toBeUndefined();
    expect(
      (overview.result?.contents as { text: string }[] | undefined)?.[0]?.text,
    ).toBe(OVERVIEW_HTML);

    const refused = await rpc(w.read, "resources/read", {
      uri: ENTRY_VIEW_URI,
    });
    expect(refused.result).toBeUndefined();
    expect(refused.error).toBeDefined();
  });

  it.each(["resources/list", "resources/read"])(
    "%s is refused without a credential, with the sign-in challenge",
    async (method) => {
      const response = await mcp.POST(
        request(
          null,
          method,
          method === "resources/read" ? { uri: BALANCES_VIEW_URI } : {},
          "draws views",
        ),
      );
      expect(response.status).toBe(401);
      expect(response.headers.get("WWW-Authenticate")).toMatch(/^Bearer /);
      expect(await response.text()).not.toContain("<html");
    },
  );

  it("are refused to a credential that is not one", async () => {
    const response = await mcp.POST(
      request("bla_not-a-real-token", "resources/list", {}, "draws views"),
    );
    expect(response.status).toBe(401);
  });

  it("are linked from balancia_get_group in the tool list", async () => {
    const w = await world();
    const listed = await rpc(w.read, "tools/list");
    const tools = listed.result?.tools as {
      name: string;
      _meta?: { ui?: { resourceUri?: string } };
    }[];
    const group = tools.find((tool) => tool.name === "balancia_get_group");
    expect(group?._meta?.ui?.resourceUri).toBe(BALANCES_VIEW_URI);
  });

  it("are linked from balancia_list_groups only for a client that draws them", async () => {
    const w = await world();
    const linkFor = async (client: Client) => {
      const listed = await rpc(w.read, "tools/list", {}, client);
      const tools = listed.result?.tools as {
        name: string;
        _meta?: { ui?: { resourceUri?: string } };
      }[];
      return tools.find((tool) => tool.name === "balancia_list_groups")?._meta
        ?.ui?.resourceUri;
    };
    expect(await linkFor("draws views")).toBe(OVERVIEW_VIEW_URI);
    expect(await linkFor("2025")).toBe(OVERVIEW_VIEW_URI);
    expect(await linkFor("does not")).toBeUndefined();
  });
});

describe("a tool's result", () => {
  it("of balancia_list_groups carries what the overview draws, the same for every client", async () => {
    const w = await world();
    const args = { name: "balancia_list_groups", arguments: {} };
    const drawn = await rpc(w.read, "tools/call", args, "draws views");
    const plain = await rpc(w.read, "tools/call", args, "does not");
    expect(drawn.result?.isError).toBeFalsy();
    expect(drawn.result?.structuredContent).toEqual(
      plain.result?.structuredContent,
    );
    const [flat] = (
      drawn.result?.structuredContent as { groups: Record<string, unknown>[] }
    ).groups;
    expect(flat).toMatchObject({
      id: w.flat.groupId,
      name: "Flat",
      status: "settled",
      settleWith: [],
      settleWithMore: 0,
      expenses: 0,
      totalSpent: [],
    });
    expect(flat).toHaveProperty("icon");
    expect(flat).toHaveProperty("iconColor");
  });

  it("is the same for a client that draws views as for one that does not", async () => {
    const w = await world();
    const args = {
      name: "balancia_get_group",
      arguments: { group: w.flat.groupId },
    };
    const drawn = await rpc(w.read, "tools/call", args, "draws views");
    const plain = await rpc(w.read, "tools/call", args, "does not");
    const old = await rpc(w.read, "tools/call", args, "2025");

    expect(drawn.result?.isError).toBeFalsy();
    expect(drawn.result?.structuredContent).toEqual(
      plain.result?.structuredContent,
    );
    expect(drawn.result?.content).toEqual(plain.result?.content);
    expect(drawn.result?.content).toEqual(old.result?.content);
    expect(drawn.result?.structuredContent).toEqual(
      old.result?.structuredContent,
    );
    // The view reads what every client reads: the group, its members, you.
    expect(drawn.result?.structuredContent).toMatchObject({
      id: w.flat.groupId,
      name: "Flat",
      you: { role: "owner" },
    });
  });
});
