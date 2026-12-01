/**
 * Liveness probe for Render's health check.
 *
 * Exists to keep the health check off `/`. Render pings `healthCheckPath`
 * every five seconds and does not let you change that, which is 17,280
 * requests a day — and with the path set to `/`, every one of them was
 * recorded by the traffic log as a human visit to the home page, because the
 * prober sends a user-agent that matches nothing in GENERIC_BOT_TOKENS and so
 * falls through to the "person with a browser" branch. One day of that buries
 * the only number the page exists to report.
 *
 * `/api` is in PRIVATE_PATH_PREFIXES, so moving the probe here excludes it
 * from the log through the rule that is already there and already tested,
 * rather than by adding a special case to `classifyRequest`.
 *
 * Deliberately a LIVENESS check, not a readiness check: it reports that this
 * process is up and answering, and touches nothing else. It must not query
 * the database. Render's response to a failing check is to restart the web
 * service, which does nothing about a database problem and takes the site
 * down on top of it — so a probe that fails when Postgres hiccups converts a
 * degraded site into an outage. If a readiness signal is ever wanted, give it
 * its own path and do not point Render at it.
 */
export const dynamic = "force-dynamic";

export function GET() {
  return new Response("ok", {
    status: 200,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
