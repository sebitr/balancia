import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { Client } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrationNames, migrationsDirectory, runMigrations } from "./migrate";

/**
 * What the upgrade that adds `users.first_session_at` makes of the accounts
 * already there.
 *
 * A scratch database is taken to the release before it, given accounts the way
 * that release would have left them, and then upgraded with the committed
 * migrations.
 */

const MIGRATION = "0052_first_session_at.sql";

const baseUrl =
  process.env.BALANCIA_TEST_DATABASE_URL ?? process.env.DATABASE_URL;
if (!baseUrl) {
  throw new Error("The integration global setup should have set DATABASE_URL");
}

const scratchName = `${new URL(baseUrl).pathname.slice(1)}_first_session_at`;

function withDatabase(name: string): string {
  const url = new URL(baseUrl!);
  url.pathname = `/${name}`;
  return url.toString();
}

async function run<T extends Record<string, unknown>>(
  database: string,
  statement: string,
): Promise<T[]> {
  const client = new Client({ connectionString: withDatabase(database) });
  await client.connect();
  try {
    return (await client.query<T>(statement)).rows;
  } finally {
    await client.end();
  }
}

let earlier: string;

beforeAll(async () => {
  earlier = mkdtempSync(path.join(tmpdir(), "balancia-before-0052-"));
  for (const name of migrationNames(migrationsDirectory())) {
    if (name < MIGRATION) {
      copyFileSync(
        path.join(migrationsDirectory(), name),
        path.join(earlier, name),
      );
    }
  }
  await run(
    "postgres",
    `DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`,
  );
  await run("postgres", `CREATE DATABASE "${scratchName}"`);
});

afterAll(async () => {
  rmSync(earlier, { recursive: true, force: true });
  await run(
    "postgres",
    `DROP DATABASE IF EXISTS "${scratchName}" WITH (FORCE)`,
  );
});

describe("the upgrade that adds first_session_at", () => {
  it("counts every account already there as entered, and no later one", async () => {
    const databaseUrl = withDatabase(scratchName);
    await runMigrations({ databaseUrl, migrationsDir: earlier });
    await run(
      scratchName,
      `INSERT INTO "users" ("email", "name", "webauthn_user_handle", "created_at", "email_verified_at")
       VALUES ('idle@example.test', 'Idle', 'a', '2025-01-02T03:04:05Z', NULL),
              ('pending@example.test', 'Pending', 'b', now() - interval '1 hour', NULL),
              ('proved@example.test', 'Proved', 'c', '2025-06-07T08:09:10Z', now())`,
    );

    const { applied } = await runMigrations({ databaseUrl });
    expect(applied[0]).toBe(MIGRATION);

    await run(
      scratchName,
      `INSERT INTO "users" ("email", "name", "webauthn_user_handle")
       VALUES ('later@example.test', 'Later', 'd')`,
    );
    const rows = await run(
      scratchName,
      `SELECT "email", "first_session_at" = "created_at" AS "entered"
       FROM "users" ORDER BY "webauthn_user_handle"`,
    );
    expect(rows).toEqual([
      { email: "idle@example.test", entered: true },
      { email: "pending@example.test", entered: true },
      { email: "proved@example.test", entered: true },
      { email: "later@example.test", entered: null },
    ]);
  });
});
