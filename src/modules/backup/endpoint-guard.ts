import "server-only";
import {
  checkHost,
  isMetadataAddress,
  type AddressGuardOptions,
} from "@/lib/security/outbound-guard";
import { BackupError } from "./errors";

/**
 * Where a backup may be pointed.
 *
 * A WebDAV address or an S3 endpoint is the one outbound destination here that
 * a *person* chooses, and the worker will connect to it every night with their
 * credentials. Left alone that is a way to make this server speak to anything
 * it can reach: the database, the metadata service of the cloud it runs in,
 * the admin panel of a router.
 *
 * The rule is the one the push endpoints already live by
 * (`internal-hosts.ts`), applied through `outbound-guard.ts`, which agent
 * access shares for the client documents it fetches. Two parts of it matter
 * more here:
 *
 *  - the **name is resolved** and every address it answers with is judged, so
 *    `internal.example.com` pointing at `10.0.0.5` does not pass for being a
 *    domain. What remains is a name that changes its answer between this check
 *    and rclone's own lookup a moment later (DNS rebinding); closing that needs
 *    the connection pinned to the address checked (`guardedLookup` does that
 *    for a connection this process opens itself), which rclone cannot do. It
 *    is named here so it is not mistaken for solved. So is its cousin: rclone
 *    follows a redirect to any address and has no option not to, so a public
 *    server can send the worker on to one this check would refuse. The
 *    credentials stay behind (rclone drops them when a redirect leaves the
 *    host, and `auth_redirect` is never set); the request does not. See
 *    `docs/cloud-backup.md` § Local-network destinations;
 *  - the operator can **allow the local network** (`BACKUP_ALLOW_PRIVATE_ENDPOINTS`),
 *    because backing up to a NAS is the commonest reason to self-host in the
 *    first place. Even then the platform's metadata addresses stay refused:
 *    nothing a person wants to back up to lives at 169.254.169.254.
 */

export type GuardOptions = AddressGuardOptions;

/**
 * The metadata-service rule lives with the rest of the outbound guard, which
 * agent access shares; re-exported so the backup code and its tests keep
 * reading it from here.
 */
export { isMetadataAddress };

export async function assertEndpointAllowed(
  endpoint: string,
  options: GuardOptions,
): Promise<void> {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new BackupError("endpoint_blocked", "That is not a web address.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new BackupError(
      "endpoint_blocked",
      "Use an http:// or https:// address.",
    );
  }

  const check = await checkHost(url.hostname, options);
  if (!check.ok && check.reason === "unresolvable") {
    throw new BackupError("unreachable", "That address does not resolve.");
  }
  if (!check.ok && check.reason === "metadata") {
    throw new BackupError(
      "endpoint_blocked",
      "That address is reserved for the server's own platform.",
    );
  }
  if (!check.ok) {
    throw new BackupError(
      "endpoint_blocked",
      "That address is on a private network. Ask the administrator of this " +
        "server to allow local addresses for backups.",
    );
  }
  const internal = check.internal;

  // Credentials over plain HTTP are only forgivable inside the house.
  if (url.protocol === "http:" && !internal) {
    throw new BackupError(
      "endpoint_blocked",
      "Use https:// — credentials would otherwise cross the internet unencrypted.",
    );
  }
}
