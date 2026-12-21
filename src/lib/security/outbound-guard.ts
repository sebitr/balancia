import "server-only";
import { lookup } from "node:dns/promises";
import { isIP, type LookupFunction } from "node:net";
import { isInternalHost, parseIpv4, parseIpv6 } from "./internal-hosts";

/**
 * Whether this server may open a connection to a host somebody else named.
 *
 * Two features make Balancia connect to an address it did not choose: cloud
 * backup, to the WebDAV or S3 endpoint a group owner typed, and agent access,
 * to the client metadata document an AI assistant names as its `client_id`.
 * Both need the same answer to the same question, so it is answered once, here.
 *
 * `internal-hosts.ts` judges a hostname as text. That is enough for a push
 * endpoint, and not for these two: a public-looking name can resolve to
 * `10.0.0.5`. So the name is **resolved, and every address it answers with is
 * judged**, as numbers rather than spellings — `isInternalHost` already reads
 * an IPv6 address carrying an IPv4 one (mapped, compatible, NAT64) by the
 * address it carries.
 *
 * Judging the answer is still not the end of it. A name that answers a public
 * address to the check and a private one to the connection a moment later (DNS
 * rebinding) passes any check that resolves on its own. `guardedLookup` closes
 * that for a caller that opens the connection itself: it *is* the resolver the
 * socket uses, so the address that is checked is the address that is
 * connected to, and there is no second answer to swap in. Backup cannot use it
 * — rclone resolves for itself — and says so in `endpoint-guard.ts`.
 */

/** Resolves a name to its addresses. Replaceable so tests need no network. */
export type Resolver = (hostname: string) => Promise<readonly string[]>;

export interface AddressGuardOptions {
  /**
   * Whether the local network is allowed. The platform's metadata addresses
   * are refused either way.
   */
  readonly allowPrivate: boolean;
  readonly resolve?: Resolver;
}

/** Why a host was refused, in words the caller translates for its own reader. */
export type AddressRefusal =
  /** The cloud's metadata service, or link-local: never, whatever is allowed. */
  | "metadata"
  /** Loopback, private, CGNAT, multicast, unspecified, and the like. */
  | "private"
  /** The name has no address. */
  | "unresolvable";

export type AddressCheck =
  | {
      readonly ok: true;
      /** The addresses the name resolved to, each one judged. */
      readonly addresses: readonly string[];
      /** Whether any of them is on the local network (allowed by the caller). */
      readonly internal: boolean;
    }
  | { readonly ok: false; readonly reason: AddressRefusal };

async function resolveAll(hostname: string): Promise<readonly string[]> {
  const records = await lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
}

/**
 * IPv4 addresses a cloud's metadata service answers on: the link-local range,
 * where AWS, Google, Azure, DigitalOcean and most others put it at
 * 169.254.169.254, and Alibaba's 100.100.100.200.
 */
function isMetadataIpv4(octets: readonly number[]): boolean {
  const [a, b, c, d] = octets;
  return (
    (a === 169 && b === 254) ||
    (a === 100 && b === 100 && c === 100 && d === 200)
  );
}

/** AWS's IPv6 metadata address, `fd00:ec2::254`, as groups. */
const AWS_IPV6_METADATA = [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254];

/**
 * The metadata services every cloud answers on, whatever else is allowed.
 *
 * Read as numbers, never matched as text. One address has many spellings, and
 * the one that arrives here is not the one anybody typed: `new URL()` rewrites
 * `http://[::ffff:169.254.169.254]/` to `[::ffff:a9fe:a9fe]`, and a check for
 * the prefix "169.254." let that through to the metadata service. So an IPv6
 * address that carries an IPv4 one in its last 32 bits — mapped
 * (`::ffff:0:0/96`), compatible (`::/96`) or NAT64 (`64:ff9b::/96`), each of
 * which reaches that IPv4 address — is judged by the address it carries.
 *
 * Takes a host or an address, bracketed or not. A name that is neither is not
 * judged here; the addresses it resolves to are.
 */
export function isMetadataAddress(hostOrAddress: string): boolean {
  const value = hostOrAddress
    .trim()
    .toLowerCase()
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "");

  const ipv4 = parseIpv4(value);
  if (ipv4) return isMetadataIpv4(ipv4);
  if (!value.includes(":")) return false;

  const groups = parseIpv6(value);
  // An IPv6 literal that cannot be read is not one to connect to.
  if (!groups) return true;
  const [g0 = 0, g1 = 0] = groups;
  const [g5 = 0, g6 = 0, g7 = 0] = groups.slice(5);
  const zeros = (from: number, to: number) =>
    groups.slice(from, to).every((group) => group === 0);

  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if (groups.every((group, index) => group === AWS_IPV6_METADATA[index])) {
    return true;
  }

  const mapped = zeros(0, 5) && g5 === 0xffff;
  const compatible = zeros(0, 6);
  const nat64 = g0 === 0x64 && g1 === 0xff9b && zeros(2, 6);
  if (mapped || compatible || nat64) {
    return isMetadataIpv4([g6 >> 8, g6 & 0xff, g7 >> 8, g7 & 0xff]);
  }

  /*
   * 6to4 (`2002::/16`) carries its IPv4 address in bits 16-48; Teredo
   * (`2001::/32`) carries the server's in bits 32-64 and the client's,
   * inverted, in the last 32. `isInternalHost` refuses both prefixes outright,
   * but that verdict is the one the local-network setting lifts, and the
   * metadata service must stay refused whatever the setting says.
   */
  const octets = (high: number, low: number) => [
    (high >> 8) & 0xff,
    high & 0xff,
    (low >> 8) & 0xff,
    low & 0xff,
  ];
  const [, , g2 = 0, g3 = 0] = groups;
  if (g0 === 0x2002) return isMetadataIpv4(octets(g1, g2));
  if (g0 === 0x2001 && g1 === 0) {
    return (
      isMetadataIpv4(octets(g2, g3)) ||
      isMetadataIpv4(octets(~g6 & 0xffff, ~g7 & 0xffff))
    );
  }
  return false;
}

/** Strips the brackets `URL` keeps around an IPv6 host. */
function bare(host: string): string {
  return host.replace(/^\[|\]$/g, "");
}

/**
 * Judges a set of addresses, and the name they came from, together.
 *
 * The name is judged as well as its answers, so `localhost`, a single label or
 * a `.local` name is refused even by a resolver that says it is public.
 */
function judge(
  host: string,
  addresses: readonly string[],
  options: AddressGuardOptions,
): AddressCheck {
  const everything = [host, ...addresses];
  if (everything.some(isMetadataAddress)) {
    return { ok: false, reason: "metadata" };
  }
  const internal = everything.some((candidate) => isInternalHost(candidate));
  if (internal && !options.allowPrivate) {
    return { ok: false, reason: "private" };
  }
  return { ok: true, addresses, internal };
}

/**
 * Resolves a host — `new URL(…).hostname`, brackets and all — and judges every
 * address it answers with.
 *
 * Answers rather than throws, so each caller words the refusal for its own
 * reader: a group owner typing a NAS address, a log line about a client
 * document.
 */
export async function checkHost(
  host: string,
  options: AddressGuardOptions,
): Promise<AddressCheck> {
  const resolve = options.resolve ?? resolveAll;

  let addresses: readonly string[];
  if (isIP(bare(host)) !== 0) {
    // Already an address; there is nothing to look up and nothing to rebind.
    addresses = [host];
  } else {
    try {
      addresses = await resolve(host);
    } catch {
      return { ok: false, reason: "unresolvable" };
    }
    if (addresses.length === 0) return { ok: false, reason: "unresolvable" };
  }
  return judge(host, addresses, options);
}

/** Thrown through a socket's lookup when the guard refuses a host. */
export class AddressRefusedError extends Error {
  readonly reason: AddressRefusal;
  constructor(reason: AddressRefusal) {
    super(`Refused to connect: ${reason}.`);
    this.name = "AddressRefusedError";
    this.reason = reason;
  }
}

/**
 * A `lookup` for `net.connect`, `https.request` and friends that only ever
 * answers with an address the guard has judged.
 *
 * The socket asks this function where to connect, and this function resolves
 * the name, judges every address, and answers with those same addresses — so
 * the connection goes to exactly what was checked. A name whose answer changes
 * between two lookups cannot exploit the gap, because there are not two
 * lookups.
 *
 * Node skips `lookup` entirely for a host that is already an IP literal, so a
 * caller must judge a literal itself with `checkHost` before connecting (or
 * refuse literals outright, as the client metadata fetch does).
 */
export function guardedLookup(options: AddressGuardOptions): LookupFunction {
  return (hostname, lookupOptions, callback) => {
    checkHost(hostname, options).then(
      (check) => {
        if (!check.ok) {
          callback(new AddressRefusedError(check.reason), "", 4);
          return;
        }
        const answers = check.addresses.map((address) => ({
          address: bare(address),
          family: isIP(bare(address)),
        }));
        const wanted =
          lookupOptions.family === 4 || lookupOptions.family === 6
            ? answers.filter((answer) => answer.family === lookupOptions.family)
            : answers;
        if (wanted.length === 0) {
          callback(new AddressRefusedError("unresolvable"), "", 4);
          return;
        }
        if (lookupOptions.all) {
          // The overload `net` uses with `autoSelectFamily`, Node's default.
          (
            callback as unknown as (
              error: Error | null,
              addresses: { address: string; family: number }[],
            ) => void
          )(null, wanted);
          return;
        }
        const [first] = wanted;
        callback(null, first!.address, first!.family);
      },
      (error: unknown) =>
        callback(
          error instanceof Error ? error : new Error(String(error)),
          "",
          4,
        ),
    );
  };
}
