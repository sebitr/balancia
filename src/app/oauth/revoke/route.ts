import { z } from "zod";
import { trackRoute } from "@/lib/metrics/http";
import { findStoredClient } from "@/modules/agent-access/clients";
import { isClientMetadataUrl } from "@/modules/agent-access/client-metadata";
import { revokeByToken } from "@/modules/agent-access/grants";
import { OAuthError } from "@/modules/agent-access/errors";
import {
  agentAccessOff,
  oauthErrorResponse,
  oauthJson,
  readParameters,
  required,
  single,
} from "../support";

/**
 * Token revocation (RFC 7009): `POST /oauth/revoke`.
 *
 * How an application says it is finished — when a person removes the connector
 * in Claude, say. It ends the whole grant, access and refresh token together,
 * and answers `200` whether or not the token was real, so that it cannot be
 * used to ask which tokens exist.
 */

const uuid = z.uuid();

export async function POST(request: Request) {
  return trackRoute("/oauth/revoke", "POST", () => handle(request));
}

async function handle(request: Request): Promise<Response> {
  const off = agentAccessOff();
  if (off) return off;

  try {
    const params = await readParameters(request);
    if (!params) {
      throw new OAuthError(
        "invalid_request",
        "Send application/x-www-form-urlencoded parameters.",
      );
    }
    const token = required(params, "token");
    const named = single(params, "client_id");
    if (named !== undefined && isClientMetadataUrl(named)) {
      // A metadata document's client goes by its address; its tokens belong to
      // its row. Without a row it was never allowed and owns no token, so
      // there is nothing to do — and, as for any token that is not real,
      // nothing to say.
      const client = await findStoredClient(named);
      if (client !== null) await revokeByToken(token, client.id);
      return oauthJson({});
    }
    if (named !== undefined && !uuid.safeParse(named).success) {
      throw new OAuthError("invalid_client", "Unknown client.");
    }
    await revokeByToken(token, named);
    return oauthJson({});
  } catch (error) {
    return oauthErrorResponse(error, "/oauth/revoke");
  }
}
