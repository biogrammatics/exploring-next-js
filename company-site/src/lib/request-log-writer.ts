import { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import {
  MAX_BOT_NAME,
  MAX_USER_AGENT,
  MAX_PATH,
  MAX_REFERRER_HOST,
  REQUEST_LOG_RETENTION_DAYS,
  DAILY_TRAFFIC_RETENTION_DAYS,
  PROBE_PATH_SENTINEL,
  MAX_METHOD,
  looksLikeProbe,
  stripControlChars,
  type Classification,
} from "@/lib/request-log";

/**
 * The write path for the request log.
 *
 * Two things shape every decision here.
 *
 * **It must never affect the request.** This runs in front of every public
 * page view. A logging failure has to be invisible: nothing here is awaited by
 * the caller, every database call is wrapped, and a database that is down
 * costs a bounded amount of memory and then starts dropping rows rather than
 * growing without limit. Losing analytics is a shrug; a 500 on the catalogue
 * because the log table was unhappy is not.
 *
 * **Writing a row per request would be the expensive part**, not the storage.
 * The Render Postgres is 0.1 CPU today and 0.5 after the launch upgrade, so
 * rows are buffered in memory and flushed as one multi-row statement every few
 * seconds. The cost is losing up to FLUSH_INTERVAL_MS of log if the process
 * restarts, which for traffic counts is nothing.
 *
 * On module state: Next's proxy documentation says not to rely on shared
 * modules or globals, because in optimised deployments the proxy can run
 * outside the app's runtime. This buffer does rely on it. That holds on Render,
 * where `next start` runs one Node process and the proxy executes in it — the
 * same single-instance assumption `lib/rate-limit.ts` already documents. If
 * this app ever moves to a platform that runs the proxy separately, the buffer
 * is the piece that has to change: the fallback is writing each row directly
 * and paying for it.
 */

interface PendingRow {
  at: Date;
  method: string;
  path: string;
  referrerHost: string | null;
  userAgent: string | null;
  channel: Classification["channel"];
  botName: string | null;
  /**
   * Where the row came from. Omitted means SERVER — the proxy saw it. CLIENT
   * means the in-page beacon reported an onward click, which the proxy cannot
   * distinguish from a prefetch (see `isPageRequest`). Both kinds increment
   * the same daily counters; this only separates them in the raw rows.
   */
  source?: "SERVER" | "CLIENT";
}

const FLUSH_INTERVAL_MS = 5_000;
/** Flush early once a batch is worth a round trip on its own. */
const FLUSH_AT_ROWS = 200;
/**
 * Hard ceiling, so an unreachable database costs a bounded amount of memory.
 * At roughly 300 bytes of JS object per row this is a few MB — survivable on a
 * 512 MB instance — and beyond it the oldest rows are dropped. Dropping is the
 * correct failure: the newest traffic is the traffic worth keeping.
 */
const MAX_BUFFER_ROWS = 10_000;

let buffer: PendingRow[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let flushing = false;
let lastPruneAt = 0;
let droppedSinceLastFlush = 0;

/**
 * user-agent string -> UserAgent.id, so the common case costs no query at all.
 * Bounded because UA cardinality genuinely is small; the clear is a crude
 * guard against a client that randomises its UA on every request.
 */
const userAgentIds = new Map<string, number>();
const MAX_CACHED_USER_AGENTS = 5_000;

/**
 * Hand a request to the log. Returns immediately and never throws — callers
 * are on the request path and must not have to care.
 */
export function recordRequest(row: PendingRow): void {
  try {
    if (buffer.length >= MAX_BUFFER_ROWS) {
      buffer.shift();
      droppedSinceLastFlush += 1;
    }
    buffer.push(row);

    if (buffer.length >= FLUSH_AT_ROWS) {
      void flush();
      return;
    }
    if (!timer) {
      timer = setTimeout(() => void flush(), FLUSH_INTERVAL_MS);
      // Do not keep the process alive just to write traffic counts.
      timer.unref?.();
    }
  } catch {
    // Recording must not surface anything to the caller, including OOM-ish
    // failures from the buffer itself.
  }
}

/** UTC midnight for the row's day. One timezone, chosen and documented. */
function utcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

async function resolveUserAgentIds(rows: PendingRow[]): Promise<void> {
  const unknown = new Set<string>();
  for (const row of rows) {
    const value = row.userAgent?.slice(0, MAX_USER_AGENT);
    if (value && !userAgentIds.has(value)) unknown.add(value);
  }
  if (unknown.size === 0) return;

  if (userAgentIds.size > MAX_CACHED_USER_AGENTS) userAgentIds.clear();

  for (const value of unknown) {
    // The row that first introduced the string carries the verdict. `update`
    // keeps lastSeen moving, which is how a crawler that stops visiting
    // becomes visible.
    //
    // This was once exactly true — classification was a pure function of the
    // user-agent. It no longer is: `looksLikeProbe` also considers the path,
    // so an ordinary Chrome string first seen fetching `/.env` is recorded
    // here as OTHER_BOT/"probe" even though real people use that same string.
    // Nothing reads these two columns for counting — RequestLog.channel is
    // per-row and correct, and the admin page groups on DailyTraffic — so the
    // consequence is confined to this table's own description of a string.
    // Anything that starts trusting UserAgent.channel needs to revisit it.
    const row = rows.find((r) => r.userAgent?.slice(0, MAX_USER_AGENT) === value);
    const record = await prisma.userAgent.upsert({
      where: { value },
      create: {
        value,
        channel: row?.channel ?? "OTHER_BOT",
        botName: row?.botName?.slice(0, MAX_BOT_NAME) ?? null,
      },
      update: {},
      select: { id: true },
    });
    userAgentIds.set(value, record.id);
  }
}

/**
 * Daily counters, incremented in the same flush that writes the raw rows.
 *
 * Doing it here rather than in a scheduled job means there is no cron to pay
 * for, nothing to forget to run, and no window where the permanent history is
 * behind the raw table. The batch is folded in memory first so a flush of 200
 * rows is one statement, not 200.
 *
 * botName is coalesced to "" because it is part of the primary key: Postgres
 * treats NULLs in a key as distinct, so a null would make every upsert insert
 * a fresh row and the counter would never increment.
 */
/**
 * Clamp and clean one row so Postgres can hold every column.
 *
 * The flush is all-or-nothing, so one value the database rejects discarded up
 * to five seconds of log. Two public inputs could produce one: a NUL byte
 * through the beacon's path, and an HTTP method longer than the column's
 * eight characters — Node accepts five such methods (AUDIT H66). Clamping
 * here rather than at each call site means a column added later is covered by
 * one change.
 */
function toRow(row: PendingRow): PendingRow {
  const path = stripControlChars(row.path).slice(0, MAX_PATH) || "/";
  return {
    ...row,
    method: stripControlChars(row.method).slice(0, MAX_METHOD),
    // Scanner sweeps invent a path per request and each became a permanent
    // rollup row. The count survives; the invented path does not.
    path: looksLikeProbe(path) ? PROBE_PATH_SENTINEL : path,
    referrerHost: row.referrerHost
      ? stripControlChars(row.referrerHost).slice(0, MAX_REFERRER_HOST)
      : null,
    userAgent: row.userAgent
      ? stripControlChars(row.userAgent).slice(0, MAX_USER_AGENT)
      : null,
    botName: row.botName
      ? stripControlChars(row.botName).slice(0, MAX_BOT_NAME)
      : null,
  };
}

async function rollUp(rows: PendingRow[]): Promise<void> {
  const counters = new Map<string, { day: Date; channel: string; botName: string; path: string; count: number }>();

  for (const row of rows) {
    const day = utcDay(row.at);
    const botName = row.botName?.slice(0, MAX_BOT_NAME) ?? "";
    const key = `${day.toISOString()}|${row.channel}|${botName}|${row.path}`;
    const existing = counters.get(key);
    if (existing) existing.count += 1;
    else counters.set(key, { day, channel: row.channel, botName, path: row.path, count: 1 });
  }

  const values = [...counters.values()].map(
    (c) =>
      Prisma.sql`(${c.day}::date, ${c.channel}::"RequestChannel", ${c.botName}, ${c.path}, ${c.count})`,
  );

  await prisma.$executeRaw`
    INSERT INTO "DailyTraffic" ("day", "channel", "botName", "path", "count")
    VALUES ${Prisma.join(values)}
    ON CONFLICT ("day", "channel", "botName", "path")
    DO UPDATE SET "count" = "DailyTraffic"."count" + EXCLUDED."count"
  `;
}

/**
 * Drop raw rows past the retention window, at most once a day.
 *
 * Deliberately a DELETE rather than partition drops: Prisma cannot model
 * partitioned tables and this project deploys with `prisma db push`, so
 * partitions would have to live outside the schema. At this volume autovacuum
 * reclaims the space without help.
 *
 * The guard is module state, so a restart can run it again. That is harmless —
 * it is idempotent and cheap once the first pass has done the work.
 */
async function pruneIfDue(): Promise<void> {
  const DAY_MS = 24 * 60 * 60 * 1000;
  if (Date.now() - lastPruneAt < DAY_MS) return;
  lastPruneAt = Date.now();

  const cutoff = new Date(Date.now() - REQUEST_LOG_RETENTION_DAYS * DAY_MS);
  await prisma.requestLog.deleteMany({ where: { at: { lt: cutoff } } });

  // DailyTraffic and UserAgent were never pruned at all, and both are keyed
  // on values the requester chooses, so anyone could add permanent rows to
  // the database that also serves checkout (AUDIT H66).
  const dailyCutoff = new Date(
    Date.now() - DAILY_TRAFFIC_RETENTION_DAYS * DAY_MS
  );
  await prisma.dailyTraffic.deleteMany({ where: { day: { lt: dailyCutoff } } });

  // A user-agent row is worth keeping only while a raw row still points at
  // it; the rollup stores botName, not the agent string. Deleting the
  // unreferenced ones bounds a table whose key is an arbitrary client string.
  await prisma.userAgent.deleteMany({ where: { requests: { none: {} } } });
}

export async function flush(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (flushing || buffer.length === 0) return;

  flushing = true;
  // Normalise before anything touches the database: one value Postgres
  // rejects would otherwise discard the whole batch (AUDIT H66).
  const batch = buffer.map(toRow);
  buffer = [];
  const dropped = droppedSinceLastFlush;
  droppedSinceLastFlush = 0;

  try {
    if (dropped > 0) {
      console.warn(`[request-log] dropped ${dropped} rows: buffer full, database slow or down`);
    }

    await resolveUserAgentIds(batch);

    await prisma.requestLog.createMany({
      data: batch.map((row) => ({
        at: row.at,
        method: row.method,
        path: row.path,
        referrerHost: row.referrerHost,
        channel: row.channel,
        botName: row.botName?.slice(0, MAX_BOT_NAME) ?? null,
        source: row.source ?? "SERVER",
        userAgentId: row.userAgent
          ? (userAgentIds.get(row.userAgent.slice(0, MAX_USER_AGENT)) ?? null)
          : null,
      })),
    });

    await rollUp(batch);
    await pruneIfDue();
  } catch (error) {
    // The batch is already detached from the buffer, so a failure drops it
    // rather than retrying forever against a database that is unwell.
    console.error("[request-log] flush failed, dropped", batch.length, "rows:", error);
  } finally {
    flushing = false;
    // Rows that arrived while this flush was in flight still need a timer.
    if (buffer.length > 0 && !timer) {
      timer = setTimeout(() => void flush(), FLUSH_INTERVAL_MS);
      timer.unref?.();
    }
  }
}
