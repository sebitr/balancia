import { describe, expect, it } from "vitest";
import {
  AddressRefusedError,
  checkHost,
  guardedLookup,
  isMetadataAddress,
} from "./outbound-guard";

/**
 * The guard every connection to a stranger's address goes through. Names
 * resolve to whatever the test says, so nothing here touches a network; the
 * backup's own view of the same rule is in `endpoint-guard.test.ts`.
 */

const resolving =
  (...addresses: string[]) =>
  async () =>
    addresses;

const publicOnly = (resolve: () => Promise<readonly string[]>) => ({
  allowPrivate: false,
  resolve,
});

describe("checkHost", () => {
  it("allows a name that resolves to the public internet", async () => {
    await expect(
      checkHost("docs.example.com", publicOnly(resolving("93.184.216.34"))),
    ).resolves.toEqual({
      ok: true,
      addresses: ["93.184.216.34"],
      internal: false,
    });
  });

  it.each([
    ["loopback", "127.0.0.1"],
    ["private", "10.0.0.5"],
    ["private", "192.168.1.10"],
    ["private", "172.20.0.1"],
    ["carrier-grade NAT", "100.64.0.1"],
    ["multicast", "224.0.0.1"],
    ["unspecified", "0.0.0.0"],
    ["IPv6 loopback", "::1"],
    ["IPv6 unspecified", "::"],
    ["IPv6 unique-local", "fd12:3456::1"],
    ["IPv6 multicast", "ff02::1"],
    ["IPv4-mapped loopback", "::ffff:127.0.0.1"],
    ["IPv4-mapped loopback, as URL writes it", "::ffff:7f00:1"],
    ["IPv4-compatible private", "::10.0.0.1"],
    ["NAT64 private", "64:ff9b::a00:1"],
  ])("refuses a public name that leads to %s (%s)", async (_, address) => {
    await expect(
      checkHost("innocent.example.com", publicOnly(resolving(address))),
    ).resolves.toEqual({ ok: false, reason: "private" });
  });

  it.each([
    ["the metadata service", "169.254.169.254"],
    ["link-local", "169.254.1.1"],
    ["Alibaba's metadata service", "100.100.100.200"],
    ["AWS's IPv6 metadata service", "fd00:ec2::254"],
    ["IPv6 link-local", "fe80::1"],
    ["the metadata service, IPv4-mapped", "::ffff:a9fe:a9fe"],
    ["the metadata service, behind NAT64", "64:ff9b::a9fe:a9fe"],
  ])(
    "refuses %s even where the local network is allowed",
    async (_, address) => {
      await expect(
        checkHost("innocent.example.com", {
          allowPrivate: true,
          resolve: resolving(address),
        }),
      ).resolves.toEqual({ ok: false, reason: "metadata" });
    },
  );

  it("refuses the whole answer when one address in it is private", async () => {
    // A connection may go to any address in the answer, so every one counts.
    await expect(
      checkHost(
        "mixed.example.com",
        publicOnly(resolving("93.184.216.34", "10.0.0.5")),
      ),
    ).resolves.toEqual({ ok: false, reason: "private" });
  });

  it.each(["localhost", "app.localhost", "printer.local", "intranet"])(
    "refuses the name %s whatever it resolves to",
    async (name) => {
      await expect(
        checkHost(name, publicOnly(resolving("93.184.216.34"))),
      ).resolves.toEqual({ ok: false, reason: "private" });
    },
  );

  it("judges an IP literal without resolving it", async () => {
    let asked = false;
    const check = await checkHost("[::1]", {
      allowPrivate: false,
      resolve: async () => {
        asked = true;
        return ["93.184.216.34"];
      },
    });
    expect(check).toEqual({ ok: false, reason: "private" });
    expect(asked).toBe(false);
  });

  it("reports a name with no address as unresolvable", async () => {
    await expect(
      checkHost("nowhere.example.com", publicOnly(resolving())),
    ).resolves.toEqual({ ok: false, reason: "unresolvable" });
    await expect(
      checkHost("nowhere.example.com", {
        allowPrivate: false,
        resolve: async () => {
          throw new Error("ENOTFOUND");
        },
      }),
    ).resolves.toEqual({ ok: false, reason: "unresolvable" });
  });
});

describe("isMetadataAddress", () => {
  it("is shared with the backup guard and reads addresses as numbers", () => {
    expect(isMetadataAddress("169.254.169.254")).toBe(true);
    expect(isMetadataAddress("[::ffff:a9fe:a9fe]")).toBe(true);
    expect(isMetadataAddress("93.184.216.34")).toBe(false);
    expect(isMetadataAddress("example.com")).toBe(false);
  });
});

/** Calls a lookup function the way `net` does, and returns what it answered. */
function lookUp(
  lookup: ReturnType<typeof guardedLookup>,
  hostname: string,
  options: { all?: boolean; family?: number } = {},
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    lookup(hostname, options, (error, address, family) => {
      if (error) reject(error);
      else resolve(options.all ? address : { address, family });
    });
  });
}

describe("guardedLookup", () => {
  it("answers the socket with the addresses it checked", async () => {
    const lookup = guardedLookup(
      publicOnly(resolving("93.184.216.34", "2606:2800:220:1::1")),
    );
    await expect(lookUp(lookup, "docs.example.com")).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
    await expect(
      lookUp(lookup, "docs.example.com", { all: true }),
    ).resolves.toEqual([
      { address: "93.184.216.34", family: 4 },
      { address: "2606:2800:220:1::1", family: 6 },
    ]);
    await expect(
      lookUp(lookup, "docs.example.com", { family: 6 }),
    ).resolves.toEqual({ address: "2606:2800:220:1::1", family: 6 });
  });

  it("refuses the socket a private answer", async () => {
    const lookup = guardedLookup(publicOnly(resolving("127.0.0.1")));
    await expect(lookUp(lookup, "evil.example.com")).rejects.toBeInstanceOf(
      AddressRefusedError,
    );
    await expect(
      lookUp(lookup, "evil.example.com", { all: true }),
    ).rejects.toMatchObject({ reason: "private" });
  });

  it("cannot be rebound: whatever the name answers, the socket gets the answer that was judged", async () => {
    // A rebinding name answers public to the first question and private to
    // the second. A guard that checks, then lets the socket look the name up
    // again, connects to the second answer. This lookup *is* the socket's
    // lookup, so each answer the socket can receive is one that was judged.
    const answers = ["93.184.216.34", "127.0.0.1"];
    let asked = 0;
    const lookup = guardedLookup({
      allowPrivate: false,
      resolve: async () => [answers[asked++ % answers.length]!],
    });

    await expect(lookUp(lookup, "rebind.example.com")).resolves.toEqual({
      address: "93.184.216.34",
      family: 4,
    });
    await expect(lookUp(lookup, "rebind.example.com")).rejects.toMatchObject({
      reason: "private",
    });
    expect(asked).toBe(2);
  });

  it("refuses a name whose answer has nothing of the family asked for", async () => {
    const lookup = guardedLookup(publicOnly(resolving("93.184.216.34")));
    await expect(
      lookUp(lookup, "docs.example.com", { family: 6 }),
    ).rejects.toMatchObject({ reason: "unresolvable" });
  });
});
