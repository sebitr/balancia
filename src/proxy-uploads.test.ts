import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";
import nextConfig from "../next.config";

/**
 * The routes that take a file, which `src/proxy.ts` does not run in front of.
 *
 * Next keeps a copy of a request's body for every route the proxy covers,
 * before any of the route's own code runs. So the few that read a large one
 * are left out of the proxy's matcher and do its two jobs for themselves,
 * through `uploadRoute`. Three lists have to agree: what the matcher leaves
 * out, what reads more than the proxy keeps, and what calls `uploadRoute`.
 */

vi.mock("@/lib/env", () => ({ isWebAssemblyInferenceEnabled: () => false }));
vi.mock("@/lib/analytics/umami", () => ({ umamiDestination: () => null }));

const { config } = await import("./proxy");
const { uploadRoute } = await import("@/lib/security/upload-route");

const behindProxy = (url: string) =>
  unstable_doesMiddlewareMatch({ config, nextConfig, url });

const ID = "5f0c5b1e-0c5e-4c57-9a43-3f1c0f6f2b11";
const UPLOADS = [
  "/api/backup/restore",
  "/api/groups/[groupId]/attachments",
  "/api/groups/[groupId]/receipt-scan",
  "/mcp/upload/[token]",
];

/** Every `route.ts` under `src/app`, by the address it answers. */
function routes(): { address: string; source: string }[] {
  const app = path.join(process.cwd(), "src", "app");
  return readdirSync(app, { recursive: true, encoding: "utf8" })
    .filter((file) => path.basename(file) === "route.ts")
    .map((file) => ({
      address: `/${path
        .dirname(file)
        .split(path.sep)
        .filter((segment) => !/^\(.*\)$/.test(segment))
        .join("/")}`,
      source: readFileSync(path.join(app, file), "utf8"),
    }));
}

const concrete = (address: string) => address.replace(/\[[^\]]+\]/g, ID);

describe("what the proxy leaves to the route", () => {
  it("is the upload routes, and every one of them says so", () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(20);
    const left = all.filter(({ address }) => !behindProxy(concrete(address)));

    expect(
      left
        .map(({ address }) => address)
        // The same bytes for everybody, and served without a policy on
        // purpose: see the matcher.
        .filter(
          (address) => !/^\/(manifest\.webmanifest|\.well-known)/.test(address),
        )
        .sort(),
    ).toEqual(UPLOADS);
    expect(
      all
        .filter(({ source }) => source.includes("uploadRoute("))
        .map(({ address }) => address)
        .sort(),
    ).toEqual(UPLOADS);
  });

  it("is only those addresses, and nothing beside or beneath them", () => {
    for (const address of [
      "/",
      "/dashboard",
      `/groups/${ID}/attachments`,
      `/api/groups/${ID}`,
      `/api/groups/${ID}/attachments/${ID}`,
      `/api/groups/${ID}/attachments-old`,
      `/api/groups/${ID}/x/attachments`,
      "/api/backup/restore/other",
      "/api/backup/restored",
      "/api/profile/avatar",
      "/api/auth/session",
      "/mcp",
      "/mcp/upload",
      "/mcp/upload/token/more",
    ]) {
      expect(behindProxy(address), address).toBe(true);
    }
  });
});

describe("uploadRoute", () => {
  const post = (headers: Record<string, string> = {}) =>
    new Request("https://balancia.example/api/backup/restore", {
      method: "POST",
      headers: { host: "balancia.example", ...headers },
      body: "x",
    });
  const answer = async () => NextResponse.json({ ok: true }, { status: 201 });

  it.each([
    ["another site", "https://evil.example"],
    ["no origin a browser would name", "null"],
    ["the same host on another port", "https://balancia.example:8443"],
  ])("refuses a post from %s without running the route", async (_, origin) => {
    const handler = vi.fn(answer);

    const response = await uploadRoute(post({ origin }), handler);

    expect(response.status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });

  it.each([
    ["the app's own pages", { origin: "https://balancia.example" }],
    ["a client that sends no origin", {}],
  ])("lets through %s", async (_, headers) => {
    const response = await uploadRoute(
      post(headers as Record<string, string>),
      answer,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ ok: true });
  });

  it("answers with the headers the proxy would have added", async () => {
    for (const response of [
      await uploadRoute(post(), answer),
      await uploadRoute(post({ origin: "https://evil.example" }), answer),
    ]) {
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "content-security-policy": "default-src 'none'; frame-ancestors 'none'",
        "x-content-type-options": "nosniff",
        "x-frame-options": "DENY",
        "referrer-policy": "strict-origin-when-cross-origin",
        "cross-origin-opener-policy": "same-origin",
        "cross-origin-resource-policy": "same-origin",
        "x-permitted-cross-domain-policies": "none",
        "strict-transport-security": "max-age=63072000; includeSubDomains",
      });
      expect(response.headers.get("x-request-id")).toMatch(/^[0-9a-f-]{36}$/);
    }
  });
});
