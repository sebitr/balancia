import "server-only";
import { Client } from "pg";
import { getEnv } from "@/lib/env";
import { logger } from "@/lib/logger";
import { decodeNotice, LIVE_CHANNEL, type GroupNotice } from "./notice";

const FIRST_GAP_MS = 1_000;
const MAX_GAP_MS = 5 * 60_000;
/** Up for this long, a connection counts as one that works. */
const SETTLED_MS = 60_000;

/**
 * The one connection of this process that hears `NOTIFY`.
 *
 * Its own and not the pool's: `LISTEN` belongs to a session, and the pool
 * hands sessions around. It never opens a transaction, which matters to more
 * than itself — PostgreSQL keeps every notice until each listening session has
 * read it, and one stuck inside a transaction would hold them all.
 *
 * A dropped connection is opened again, sooner at first and then less and less
 * often. The gap goes back to a second only once a connection has lasted, so
 * a server that accepts and hangs up is not asked every second. The log hears
 * of the first failure and of the recovery, and of nothing in between.
 */
export class NoticeListener {
  private client: Client | null = null;
  private retry: NodeJS.Timeout | null = null;
  private gap = FIRST_GAP_MS;
  private wanted = false;
  private complained = false;

  constructor(
    private readonly on: {
      readonly notice: (notice: GroupNotice) => void;
      /** Listening, for the first time or again: anything may have been missed. */
      readonly listening: () => void;
    },
  ) {}

  start(): void {
    if (this.wanted) return;
    this.wanted = true;
    void this.connect();
  }

  async stop(): Promise<void> {
    this.wanted = false;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    const client = this.client;
    this.client = null;
    await client?.end().catch(() => undefined);
  }

  private async connect(): Promise<void> {
    const client = new Client({
      connectionString: getEnv().DATABASE_URL,
      connectionTimeoutMillis: 10_000,
      keepAlive: true,
      application_name: "balancia-live",
    });
    this.client = client;
    let since: number | null = null;

    const lose = (error?: unknown) => {
      // Already dealt with, or let go of on purpose.
      if (this.client !== client) return;
      this.client = null;
      void client.end().catch(() => undefined);

      if (since !== null && Date.now() - since > SETTLED_MS) {
        this.gap = FIRST_GAP_MS;
        this.complained = false;
      }
      if (!this.complained) {
        this.complained = true;
        logger.warn(
          { err: error, retryInMs: this.gap },
          "Not listening for group changes; open pages hear of them later",
        );
      }
      this.retry = setTimeout(() => void this.connect(), this.gap);
      this.retry.unref();
      this.gap = Math.min(this.gap * 2, MAX_GAP_MS);
    };

    // Attached for good: an `error` with nobody to hear it ends the process.
    client.on("error", lose);
    client.on("end", () => lose());
    client.on("notification", ({ payload }) => {
      const notice = decodeNotice(payload);
      if (notice) this.on.notice(notice);
    });

    try {
      await client.connect();
      await client.query(`LISTEN ${LIVE_CHANNEL}`);
    } catch (error) {
      lose(error);
      return;
    }
    // Stopped while it was connecting.
    if (this.client !== client) {
      void client.end().catch(() => undefined);
      return;
    }
    since = Date.now();
    this.on.listening();
  }
}
