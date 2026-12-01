import Link from "next/link";
import type { RequestChannel } from "@/generated/prisma/client";
import { requireAdminPage } from "@/lib/auth-guards";
import { prisma } from "@/lib/db";
import {
  CHANNEL_LABELS,
  HUMAN_CHANNELS,
  REQUEST_LOG_RETENTION_DAYS,
} from "@/lib/request-log";

export const metadata = { title: "Traffic" };

/**
 * Who asks for the public pages, and whether AI assistants are among them.
 *
 * Reads DailyTraffic for everything historical — that table is the permanent
 * record and is already aggregated, so these queries stay small however long
 * the site runs. Only the "recently seen" panel touches raw rows.
 *
 * Days are UTC, because that is how the counters are keyed. For a question
 * like "is ClaudeBot reading the services page, and is that trending up",
 * the timezone of the boundary does not matter; consistency does.
 */

const WINDOW_DAYS = 30;

function startOfUtcDay(daysAgo: number): Date {
  const now = new Date();
  const day = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
  );
  day.setUTCDate(day.getUTCDate() - daysAgo);
  return day;
}

/** A plain bar, sized against the largest value in its own table. */
function Bar({ value, max }: { value: number; max: number }) {
  const pct = max > 0 ? Math.max(2, Math.round((value / max) * 100)) : 0;
  return (
    <div className="h-2 w-full rounded bg-gray-100" aria-hidden="true">
      <div className="h-2 rounded bg-blue-500" style={{ width: `${pct}%` }} />
    </div>
  );
}

export default async function AdminTrafficPage() {
  await requireAdminPage();

  const since = startOfUtcDay(WINDOW_DAYS - 1);

  const [byChannel, byBot, aiPaths, recent, totalRaw, oldestRaw, unnamed] = await Promise.all([
    prisma.dailyTraffic.groupBy({
      by: ["channel"],
      where: { day: { gte: since } },
      _sum: { count: true },
    }),
    prisma.dailyTraffic.groupBy({
      by: ["botName", "channel"],
      where: { day: { gte: since }, channel: { in: ["AI_CRAWLER", "SEARCH_CRAWLER"] } },
      _sum: { count: true },
    }),
    prisma.dailyTraffic.groupBy({
      by: ["path"],
      where: { day: { gte: since }, channel: { in: ["AI_CRAWLER", "AI_REFERRAL"] } },
      _sum: { count: true },
      orderBy: { _sum: { count: "desc" } },
      take: 15,
    }),
    prisma.requestLog.findMany({
      orderBy: { id: "desc" },
      take: 25,
      select: {
        id: true,
        at: true,
        path: true,
        channel: true,
        botName: true,
        referrerHost: true,
        source: true,
        // The "Who / from" column read "—" on every automated row, because
        // `classifyRequest` only names crawlers it recognises and everything
        // else gets a null botName. The user-agent was in the database the
        // whole time and simply was not selected, so a scanner sweep showed
        // up completely anonymous.
        userAgent: { select: { value: true } },
      },
    }),
    prisma.requestLog.count(),
    prisma.requestLog.findFirst({ orderBy: { at: "asc" }, select: { at: true } }),
    // Automated traffic the classifier could not name. Grouped on the raw
    // rows rather than on UserAgent.channel, because that column records
    // whatever the string was first seen doing and is no longer a reliable
    // description of it (see request-log-writer.ts).
    prisma.requestLog.groupBy({
      by: ["userAgentId"],
      where: {
        at: { gte: since },
        channel: "OTHER_BOT",
        botName: null,
        userAgentId: { not: null },
      },
      _count: { _all: true },
      orderBy: { _count: { id: "desc" } },
      take: 12,
    }),
  ]);

  const unnamedAgents = await prisma.userAgent.findMany({
    where: { id: { in: unnamed.map((r) => r.userAgentId).filter((id) => id !== null) } },
    select: { id: true, value: true, lastSeen: true },
  });
  const agentValues = new Map(unnamedAgents.map((a) => [a.id, a]));
  const unnamedRows = unnamed
    .map((r) => ({
      value: agentValues.get(r.userAgentId!)?.value ?? "(unknown)",
      lastSeen: agentValues.get(r.userAgentId!)?.lastSeen ?? null,
      count: r._count._all,
    }))
    .filter((r) => r.value !== "(unknown)");

  const channelTotals = new Map<RequestChannel, number>();
  for (const row of byChannel) channelTotals.set(row.channel, row._sum.count ?? 0);

  const total = [...channelTotals.values()].reduce((a, b) => a + b, 0);
  const humans = HUMAN_CHANNELS.reduce((sum, c) => sum + (channelTotals.get(c) ?? 0), 0);
  const aiCrawls = channelTotals.get("AI_CRAWLER") ?? 0;
  const aiVisits = channelTotals.get("AI_REFERRAL") ?? 0;

  const channelRows = [...channelTotals.entries()].sort((a, b) => b[1] - a[1]);
  const channelMax = channelRows[0]?.[1] ?? 0;

  const botRows = byBot
    .map((r) => ({
      name: r.botName || "unnamed",
      channel: r.channel,
      count: r._sum.count ?? 0,
    }))
    .sort((a, b) => b.count - a.count);
  const botMax = botRows[0]?.count ?? 0;

  const pathMax = aiPaths[0]?._sum.count ?? 0;

  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-gray-900">Traffic</h1>
        <p className="text-gray-600 mt-1">
          Public pages only, last {WINDOW_DAYS} days (UTC). Recorded on the server, so this
          counts crawlers — which run no JavaScript and are invisible to browser-based
          analytics — as well as people. One row is one page read. Arrivals and crawler
          reads are recorded by the server; onward clicks are reported by the page
          itself, because the server cannot tell a real click from the links Next
          fetches ahead of time.
        </p>
      </div>

      {total === 0 ? (
        <div className="bg-white rounded-xl border border-gray-200 p-8 text-center">
          <p className="text-gray-600">
            Nothing recorded yet. Requests for public pages are counted from the moment this
            deploys; private areas ({"/admin"}, {"/account"}, {"/cart"}, {"/checkout"},{" "}
            {"/auth"}) are never logged.
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            {[
              { label: "AI crawler reads", value: aiCrawls, hint: "GPTBot, ClaudeBot, …" },
              { label: "Visits from AI", value: aiVisits, hint: "people arriving from an answer" },
              { label: "People", value: humans, hint: "all human channels" },
              { label: "All requests", value: total, hint: "including every bot" },
            ].map((card) => (
              <div key={card.label} className="bg-white rounded-xl border border-gray-200 p-5">
                <div className="text-sm text-gray-500">{card.label}</div>
                <div className="text-3xl font-bold text-gray-900 mt-1">
                  {card.value.toLocaleString()}
                </div>
                <div className="text-xs text-gray-400 mt-1">{card.hint}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <section className="bg-white rounded-xl border border-gray-200 p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Where requests come from</h2>
              <ul className="space-y-3">
                {channelRows.map(([channel, count]) => (
                  <li key={channel}>
                    <div className="flex justify-between text-sm mb-1">
                      <span className="text-gray-700">{CHANNEL_LABELS[channel]}</span>
                      <span className="text-gray-900 font-medium tabular-nums">
                        {count.toLocaleString()}
                      </span>
                    </div>
                    <Bar value={count} max={channelMax} />
                  </li>
                ))}
              </ul>
            </section>

            <section className="bg-white rounded-xl border border-gray-200 p-6">
              <h2 className="text-lg font-semibold text-gray-900 mb-4">Which crawlers</h2>
              {botRows.length === 0 ? (
                <p className="text-sm text-gray-500">No crawlers seen yet.</p>
              ) : (
                <ul className="space-y-3">
                  {botRows.map((bot) => (
                    <li key={`${bot.channel}-${bot.name}`}>
                      <div className="flex justify-between text-sm mb-1">
                        <span className="text-gray-700">
                          {bot.name}
                          {bot.channel === "AI_CRAWLER" && (
                            <span className="ml-2 text-xs bg-blue-100 text-blue-800 px-1.5 py-0.5 rounded">
                              AI
                            </span>
                          )}
                        </span>
                        <span className="text-gray-900 font-medium tabular-nums">
                          {bot.count.toLocaleString()}
                        </span>
                      </div>
                      <Bar value={bot.count} max={botMax} />
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </div>

          <section className="bg-white rounded-xl border border-gray-200 p-6">
            <h2 className="text-lg font-semibold text-gray-900 mb-1">
              What AI is reading
            </h2>
            <p className="text-sm text-gray-500 mb-4">
              Pages fetched by AI crawlers or landed on from an AI answer. This is the list
              worth acting on: it says which pages are shaping what assistants tell people
              about BioGrammatics.
            </p>
            {aiPaths.length === 0 ? (
              <p className="text-sm text-gray-500">No AI traffic recorded yet.</p>
            ) : (
              <ul className="space-y-3">
                {aiPaths.map((row) => (
                  <li key={row.path}>
                    <div className="flex justify-between text-sm mb-1 gap-4">
                      <span className="text-gray-700 font-mono text-xs truncate">{row.path}</span>
                      <span className="text-gray-900 font-medium tabular-nums shrink-0">
                        {(row._sum.count ?? 0).toLocaleString()}
                      </span>
                    </div>
                    <Bar value={row._sum.count ?? 0} max={pathMax} />
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {/*
        The crawler table in lib/request-log.ts will always lag: new AI
        crawlers appear constantly and an unlisted one merely matches the
        generic "bot" token, landing in OTHER_BOT — the bucket nobody watches.
        Reflectionbot arrived on 2026-12-01 and did exactly that.

        So rather than chase a published list (mostly SEO blogs, and a
        measurable share of AI user-agents are spoofed), this panel makes the
        gap visible. Anything here that names an AI company belongs in
        AI_CRAWLERS, and adding it is a one-line change.
      */}
      <section className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-1">
          Automated, but unrecognised
        </h2>
        <p className="text-sm text-gray-500 mb-4">
          Bots the classifier could not name, by request count over the last{" "}
          {WINDOW_DAYS} days. Worth a glance now and then: if one of these is an AI
          crawler, it is being counted as a generic script and its reads are missing
          from the AI numbers above. Add it to <code>AI_CRAWLERS</code> in{" "}
          <code>lib/request-log.ts</code>.
        </p>
        {unnamedRows.length === 0 ? (
          <p className="text-sm text-gray-500">Nothing unrecognised.</p>
        ) : (
          <ul className="space-y-2">
            {unnamedRows.map((row) => (
              <li
                key={row.value}
                className="flex justify-between gap-4 border-b border-gray-100 pb-2 last:border-0"
              >
                <span
                  className="text-xs font-mono text-gray-700 break-all"
                  title={row.value}
                >
                  {row.value}
                </span>
                <span className="text-sm text-gray-900 font-medium tabular-nums shrink-0">
                  {row.count.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="bg-white rounded-xl border border-gray-200 p-6">
        <h2 className="text-lg font-semibold text-gray-900 mb-1">Recently seen</h2>
        <p className="text-sm text-gray-500 mb-4">
          Raw rows, kept {REQUEST_LOG_RETENTION_DAYS} days
          {oldestRaw ? ` (oldest: ${oldestRaw.at.toISOString().slice(0, 10)})` : ""}.{" "}
          {totalRaw.toLocaleString()} stored. The counts above come from daily totals, which
          are kept permanently.
        </p>
        {recent.length === 0 ? (
          <p className="text-sm text-gray-500">Nothing yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left border-b border-gray-200 text-gray-500">
                  <th className="py-2 pr-4 font-medium">When (UTC)</th>
                  <th className="py-2 pr-4 font-medium">Path</th>
                  <th className="py-2 pr-4 font-medium">Channel</th>
                  <th className="py-2 font-medium">Who / from</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((row) => (
                  <tr key={row.id} className="border-b border-gray-100">
                    <td className="py-2 pr-4 whitespace-nowrap text-gray-500 tabular-nums">
                      {row.at.toISOString().slice(5, 16).replace("T", " ")}
                    </td>
                    <td className="py-2 pr-4 font-mono text-xs text-gray-900">{row.path}</td>
                    <td className="py-2 pr-4 whitespace-nowrap text-gray-700">
                      {CHANNEL_LABELS[row.channel]}
                    </td>
                    <td className="py-2 text-gray-500">
                      {row.botName ? (
                        <span
                          className={
                            row.botName === "probe"
                              ? "text-xs bg-amber-100 text-amber-900 px-1.5 py-0.5 rounded"
                              : ""
                          }
                        >
                          {row.botName}
                        </span>
                      ) : (
                        row.referrerHost ?? "—"
                      )}
                      {/* The user-agent is the fallback, not a replacement: a
                          named crawler or a referrer host says more in less
                          space. Truncated with the full string on hover. */}
                      {!row.botName && !row.referrerHost && row.userAgent?.value && (
                        <span
                          className="block text-xs text-gray-400 truncate max-w-[22rem]"
                          title={row.userAgent.value}
                        >
                          {row.userAgent.value}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="text-sm text-gray-500">
        No cookies, no JavaScript, no IP addresses and no visitor identifiers are involved —
        which is why this needs no consent banner. See{" "}
        <Link href="/cookies" className="text-blue-600 hover:underline">
          the cookie policy
        </Link>
        , which lists everything the site does store in a browser.
      </p>
    </div>
  );
}
