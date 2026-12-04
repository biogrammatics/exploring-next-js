import { NextResponse, type NextRequest } from "next/server";
import { rateLimitResponse } from "@/lib/rate-limit";
import {
  classifyRequest,
  isBeaconChannel,
  referrerHost,
  sanitizeBeaconPath,
} from "@/lib/request-log";
import { recordRequest } from "@/lib/request-log-writer";
import { BODY_LIMITS, readJsonBody } from "@/lib/request-body";

/**
 * The half of the traffic log the server cannot see.
 *
 * `src/proxy.ts` records page requests, which covers every crawler and every
 * arrival. It cannot record an onward click: in the App Router a click on an
 * in-site link is an RSC fetch whose headers are byte-identical to the
 * prefetch Next fires for every link in the viewport — all nineteen of them,
 * checked against a production build on 2026-12-01, with `RSC`,
 * `Next-Router-Prefetch` and the `_rsc` parameter all stripped before the
 * proxy runs. Counting those fetches turned one page view into eleven; not
 * counting them lost onward browsing. The browser is the only place that
 * knows which is which, so it tells us.
 *
 * Privacy is unchanged by design, and this is the reason the endpoint takes
 * what it takes and nothing else. Nothing is stored in the browser: no
 * cookie, no localStorage, no identifier, nothing that joins two requests
 * into a session. Only the path and the referrer's host are kept, exactly as
 * for a server-observed row, which is why the log still needs no consent.
 *
 * Attribution comes free from a quirk worth knowing: `document.referrer` does
 * not change across a client-side navigation — verified, it stays "" after
 * soft-navigating from "/" — so a visitor who arrived from an AI answer
 * carries that referrer on every page they go on to read. That is what makes
 * "which pages is AI sending people into" answerable without tracking anyone.
 *
 * Everything here is attacker-controlled. The endpoint is public and
 * unauthenticated, so it is rate limited, the path is validated rather than
 * trusted, and a crawler classification is refused outright — no amount of
 * forged user-agent may write into the crawler numbers, which stay
 * server-observed.
 */

const BEACON_RATE_LIMIT = {
  name: "traffic-beacon",
  // Generous: this is one call per onward click, and a person reading through
  // a catalogue legitimately clicks a lot. Low enough that a single source
  // cannot meaningfully distort a day's counts.
  limit: 120,
  windowMs: 60_000,
};

export async function POST(request: NextRequest): Promise<NextResponse> {
  const limited = rateLimitResponse(BEACON_RATE_LIMIT, request.headers);
  if (limited) return limited;

  // The beacon carries one path and one referrer host and is public and
  // unauthenticated, so it gets the tightest cap in the app (AUDIT M73).
  const body = await readJsonBody<Record<string, unknown>>(
    request,
    BODY_LIMITS.beacon
  );
  if (body.response) return body.response;

  const { path: rawPath, referrer: rawReferrer } = body.value ?? {};

  const path = sanitizeBeaconPath(rawPath);
  if (!path) return NextResponse.json({ ok: false }, { status: 400 });

  const referrer = typeof rawReferrer === "string" ? rawReferrer.slice(0, 2048) : null;

  const { channel, botName } = classifyRequest({
    userAgent: request.headers.get("user-agent"),
    referrer,
    host: request.headers.get("host"),
    // Also hardening: a probe path posted here classifies as OTHER_BOT, which
    // `isBeaconChannel` then refuses outright.
    path,
  });

  // Refused rather than coerced: a crawler classification here is a forged
  // user-agent, and silently filing it as human would be its own lie.
  if (!isBeaconChannel(channel)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }

  recordRequest({
    at: new Date(),
    method: "GET",
    path,
    referrerHost: referrerHost(referrer),
    userAgent: request.headers.get("user-agent"),
    channel,
    botName,
    source: "CLIENT",
  });

  // 204: the page has nothing to do with the answer, and sendBeacon ignores it.
  return new NextResponse(null, { status: 204 }) as NextResponse;
}
