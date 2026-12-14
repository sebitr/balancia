import { describe, expect, it } from "vitest";
import { isInternalHost, isSendableEndpoint } from "./internal-hosts";

/**
 * The one outbound request whose destination a user picks.
 *
 * A Web Push endpoint is stored against an account and called by the worker
 * on every notification, so what it is allowed to name is the whole of the
 * question. The cases below are the addresses that are never a push service
 * and always somebody's internal network.
 */
describe("isInternalHost", () => {
  it.each([
    ["127.0.0.1", "loopback"],
    ["127.1.2.3", "the rest of 127/8"],
    ["10.0.0.5", "RFC 1918"],
    ["172.16.0.1", "the bottom of 172.16/12"],
    ["172.31.255.254", "the top of 172.16/12"],
    ["192.168.1.1", "RFC 1918"],
    ["169.254.169.254", "the cloud metadata address"],
    ["169.254.0.1", "link-local generally"],
    ["100.64.0.1", "carrier-grade NAT"],
    ["0.0.0.0", "this network"],
    ["198.18.0.1", "benchmarking"],
    ["224.0.0.1", "multicast"],
    ["localhost", "the name"],
    ["app.localhost", "a subdomain of it"],
    ["printer.local", "mDNS"],
    ["thing.home.arpa", "the home network suffix"],
    ["intranet", "a single label, resolved through a search domain"],
    ["[::1]", "IPv6 loopback"],
    ["[::]", "IPv6 unspecified"],
    ["[fe80::1]", "IPv6 link-local"],
    ["[fd00::1]", "IPv6 unique-local"],
    ["[::ffff:127.0.0.1]", "IPv4-mapped loopback"],
    ["[::ffff:7f00:1]", "IPv4-mapped loopback, as URL spells it"],
    ["[0:0:0:0:0:ffff:a9fe:a9fe]", "IPv4-mapped metadata, written out"],
    ["[::7f00:1]", "IPv4-compatible loopback"],
    ["[64:ff9b::a9fe:a9fe]", "cloud metadata through NAT64"],
    ["[64:ff9b:1:ab::a00:5]", "local-use NAT64"],
    ["[ff02::1]", "IPv6 multicast"],
    ["[fec0::1]", "deprecated site-local, bottom of fec0::/10"],
    ["[feff:ffff::1]", "deprecated site-local, top of fec0::/10"],
    ["[FEC0:0:0:1::5]", "site-local, upper case and expanded"],
    ["[fec0::1%eth0]", "site-local with a zone"],
    ["[2002:7f00:1::]", "6to4 wrapping loopback"],
    ["[2002:a9fe:a9fe::]", "6to4 wrapping the metadata address"],
    ["[2002:808:808::1]", "6to4 wrapping a public address, refused whole"],
    ["[2002:0a00:0005:0:0:0:0:1]", "6to4 wrapping 10.0.0.5, written out"],
    ["[2002:A9FE:A9FE::1]", "6to4, upper case"],
    ["2002:7f00:1::", "6to4 with no brackets"],
    ["[2001:0:4136:e378:8000:63bf:5601:5601]", "Teredo"],
    ["[FE80::1%eth0]", "link-local with a zone"],
    ["[1::2::3]", "an address with two elisions"],
    ["[12345::1]", "a group too wide to be one"],
    ["[1:2:3:4:5:6:7:8:9]", "nine groups"],
    ["", "nothing at all"],
  ])("refuses %s (%s)", (host) => {
    expect(isInternalHost(host)).toBe(true);
  });

  it.each([
    "fcm.googleapis.com",
    "updates.push.services.mozilla.com",
    "web.push.apple.com",
    "wns2-par02p.notify.windows.com",
    "8.8.8.8",
    "203.0.113.10",
    "push.example.org",
    "[2606:4700:4700::1111]",
    "[2001:4860:4860:0:0:0:0:8888]",
    // The prefixes either side of the refused ones.
    "[2001:1::1]",
    "[2003::1]",
    "[fe7f::1]",
    "[ff::1]",
    // Judged by the IPv4 address inside, which is public.
    "[::ffff:808:808]",
    "[64:ff9b::808:808]",
  ])("allows %s", (host) => {
    expect(isInternalHost(host)).toBe(false);
  });

  /*
   * A leading zero is read as octal by some resolvers and as decimal by
   * others, which is a way of writing 127.0.0.1 that a naive parser waves
   * through. Anything this cannot read confidently is refused rather than
   * guessed at.
   */
  it("refuses an octal-looking address rather than misreading it", () => {
    expect(isInternalHost("0177.0.0.1")).toBe(true);
    expect(isInternalHost("010.0.0.1")).toBe(true);
  });

  it("ignores casing and a trailing root dot", () => {
    expect(isInternalHost("LOCALHOST")).toBe(true);
    expect(isInternalHost("fcm.googleapis.com.")).toBe(false);
  });
});

describe("isSendableEndpoint", () => {
  it.each([
    "https://fcm.googleapis.com/fcm/send/abc123:APA91b",
    "https://updates.push.services.mozilla.com/wpush/v2/abc123",
    "https://web.push.apple.com/QDcbQwertyAbc123",
    "https://wns2-par02p.notify.windows.com/w/?token=abc",
    "https://[2606:4700:4700::1111]/push",
  ])("accepts %s", (endpoint) => {
    expect(isSendableEndpoint(endpoint)).toBe(true);
  });

  it.each([
    ["http://fcm.googleapis.com/fcm/send/abc", "plain HTTP"],
    ["https://169.254.169.254/latest/meta-data/", "cloud metadata"],
    ["https://10.0.0.5/internal", "a private address"],
    ["https://[::1]:8080/", "IPv6 loopback with a port"],
    ["file:///etc/passwd", "another scheme entirely"],
    ["not a url", "something that will not parse"],
  ])("refuses %s (%s)", (endpoint) => {
    expect(isSendableEndpoint(endpoint)).toBe(false);
  });

  /*
   * The hostname is judged after `new URL()` has had it, and the parser
   * rewrites an IPv6 literal on the way through: `[::ffff:127.0.0.1]` comes
   * out as `[::ffff:7f00:1]`. A check that only knew the spelling somebody
   * typed passed every one of these as a public address.
   */
  it.each([
    ["https://[::ffff:127.0.0.1]/", "IPv4-mapped loopback"],
    ["https://[::ffff:7f00:1]/", "the same, already in hex"],
    ["https://[::ffff:169.254.169.254]/", "IPv4-mapped cloud metadata"],
    ["https://[::ffff:10.0.0.5]:8443/", "IPv4-mapped private, with a port"],
    ["https://[::127.0.0.1]/", "IPv4-compatible loopback"],
    ["https://[64:ff9b::a9fe:a9fe]/", "cloud metadata through NAT64"],
    ["https://[64:ff9b::169.254.169.254]/", "the same, dotted"],
    ["https://[ff02::1]/", "IPv6 multicast"],
  ])("refuses %s (%s)", (endpoint) => {
    expect(isSendableEndpoint(endpoint)).toBe(false);
  });

  /*
   * The port is not part of the decision — a host is internal or it is not —
   * but it must not confuse the hostname out of the URL either.
   */
  it("reads the host, not the authority", () => {
    expect(isSendableEndpoint("https://push.example.org:8443/x")).toBe(true);
    expect(isSendableEndpoint("https://192.168.0.9:8443/x")).toBe(false);
  });
});
