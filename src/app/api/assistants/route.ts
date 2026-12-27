import { answerAsUser } from "@/app/api/answer";
import { getEnv } from "@/lib/env";
import { trackRoute } from "@/lib/metrics/http";
import { listConnections } from "@/modules/agent-access/grants";
import { mcpResourceUrl } from "@/modules/agent-access/metadata";
import { serializeConnection } from "@/modules/agent-access/serialize";

const ROUTE = "/api/assistants";

/**
 * The AI assistants connected to the account, and the address to give one.
 * Where the operator has switched them off there is neither, as the web has no
 * such screen there.
 */
export async function GET(request: Request) {
  return trackRoute(ROUTE, "GET", () =>
    answerAsUser(request, { route: ROUTE, method: "GET" }, async (user) => {
      const env = getEnv();
      if (!env.agentAccessEnabled) {
        return { enabled: false, address: null, connections: [] };
      }
      const connections = await listConnections(user.userId);
      return {
        enabled: true,
        address: mcpResourceUrl(env.appOrigin),
        connections: connections.map(serializeConnection),
      };
    }),
  );
}
