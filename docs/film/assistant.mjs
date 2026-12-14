/**
 * The assistant's side of scene 4: real requests to the instance's `/mcp`
 * endpoint, made with an API key created through the settings screen, as
 * docs/ai-agents.md describes for a client that only sends a header.
 *
 * The chat window in the film is a drawing. What it says is not: the tool
 * name and every amount in it come out of the answers this file collects.
 */

/** Create a read-and-write API key through Settings → Sign-in & security. */
export async function createApiKey(context, base) {
  const page = await context.newPage();
  await page.goto(`${base}/settings/security`);
  await page
    .getByPlaceholder("What is this key for")
    .or(page.getByLabel("What is this key for"))
    .first()
    .fill("Project film");
  await page.getByRole("combobox", { name: "What it may do" }).click();
  await page
    .getByRole("option", { name: /make changes|write/i })
    .first()
    .click();
  await page.getByRole("button", { name: "Create key" }).click();
  const shown = page.getByText(/blc_[A-Za-z0-9_-]{16,}/).first();
  await shown.waitFor({ timeout: 10_000 });
  const key = (await shown.textContent()).match(/blc_[A-Za-z0-9_-]+/)[0];
  await page.close();
  return key;
}

/** A minimal MCP client over streamable HTTP: one request, one answer. */
export function connect(base, key) {
  let id = 0;
  let session;
  async function rpc(method, params) {
    id += 1;
    const response = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${key}`,
        ...(session ? { "mcp-session-id": session } : {}),
        "mcp-protocol-version": "2025-06-18",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    });
    session = response.headers.get("mcp-session-id") ?? session;
    const text = await response.text();
    if (!response.ok) throw new Error(`${method}: ${response.status} ${text}`);
    const body =
      text.startsWith("event:") || text.startsWith("data:")
        ? text
            .split("\n")
            .filter((line) => line.startsWith("data:"))
            .map((line) => line.slice(5).trim())
            .join("")
        : text;
    const message = JSON.parse(body);
    if (message.error)
      throw new Error(`${method}: ${JSON.stringify(message.error)}`);
    return message.result;
  }
  return {
    async initialize() {
      return rpc("initialize", {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "balancia-film", version: "1.0.0" },
      });
    },
    listTools: () => rpc("tools/list", {}),
    call: (name, args) => rpc("tools/call", { name, arguments: args }),
  };
}
