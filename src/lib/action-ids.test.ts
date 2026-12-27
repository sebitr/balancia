import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const NAME = "NEXT_SERVER_ACTIONS_ENCRYPTION_KEY";

async function keyAfterConfig(own?: string): Promise<string | undefined> {
  vi.resetModules();
  vi.stubEnv(NAME, own);
  await import("../../next.config");
  return process.env[NAME];
}

function sources(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.tsx?$/.test(path) && !/\.test\.tsx?$/.test(path))
    .map((path) => join(directory, path));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the key a build names its server actions with", () => {
  it("is the same for every build", async () => {
    const first = await keyAfterConfig();
    expect(first).toBeDefined();
    expect(await keyAfterConfig()).toBe(first);
  });

  it("is one Next accepts", async () => {
    const key = (await keyAfterConfig()) ?? "";
    expect(Buffer.from(key, "base64")).toHaveLength(32);
  });

  it("gives way to one the operator set", async () => {
    const own = Buffer.alloc(32, 7).toString("base64");
    expect(await keyAfterConfig(own)).toBe(own);
  });

  /*
   * The key is in the repository, so it must have nothing to keep secret. The
   * one thing Next encrypts with it is what an action written inside a
   * component closes over; an action in a file of its own closes over nothing.
   */
  it("has nothing to encrypt, no action being written inside a function", () => {
    const inline = sources(join(process.cwd(), "src")).filter((path) =>
      /^[^\S\n]+["']use server["']/m.test(readFileSync(path, "utf8")),
    );
    expect(inline).toEqual([]);
  });
});
