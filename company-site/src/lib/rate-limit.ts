import { NextResponse } from "next/server";

/**
 * Interim in-memory rate limiter (fixed window per key).
 *
 * Good enough for the current single-instance web service: it bounds
 * mail-bombing, enumeration and job-submission abuse from one client. It is
 * NOT shared across instances or restarts — replace the store with Upstash
 * Redis or Arcjet before scaling past one instance (AUDIT.md H37).
 *
 * Disabled under Vitest (NODE_ENV=test) unless RATE_LIMIT_IN_TESTS=1, so
 * route tests can call handlers repeatedly; rate-limit.test.ts exercises the
 * limiter directly with an injected clock.
 */
export interface RateLimitRule {
  /** Identifies the bucket family, e.g. "send-magic-link". */
  name: string;
  /** Max requests per window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
}

type Bucket = { count: number; resetAt: number };

const store = new Map<string, Bucket>();
let lastSweep = 0;

function sweep(now: number) {
  if (now - lastSweep < 60_000) return;
  lastSweep = now;
  for (const [k, b] of store) if (b.resetAt <= now) store.delete(k);
}

/**
 * The client's address, as far as our own infrastructure can vouch for it.
 *
 * This used to be `xForwardedFor.split(",")[0]` — the LEFTMOST entry. That is
 * the one value in the whole chain the client writes themselves: proxies
 * append, so a request carrying `X-Forwarded-For: 1.2.3.4` arrives as
 * `1.2.3.4, <real client>`, and taking the left gave every request whatever
 * bucket its sender asked for. Rotating one header defeated every per-IP
 * limit in the application (AUDIT H67).
 *
 * The rule now is to trust only headers our own edge sets and a client
 * cannot forge through it:
 *
 *   1. `CF-Connecting-IP` — Cloudflare sets this to the connecting address
 *      and overwrites any client-supplied copy. beta.biogrammatics.com is
 *      behind Cloudflare, so this is the authoritative value in production.
 *   2. `X-Real-IP` — set by Render's proxy, same guarantee one hop in.
 *   3. The RIGHTMOST `X-Forwarded-For` entry — the hop nearest us, appended
 *      by the proxy that handed us the request, rather than the leftmost
 *      entry the client authored.
 *
 * None of these is reachable in local development, where the fallback is a
 * single shared bucket. That is deliberate: a limiter that cannot identify
 * callers should throttle everyone rather than no one.
 */
export function clientIp(headers: Headers): string {
  const cf = headers.get("cf-connecting-ip")?.trim();
  if (cf) return cf;

  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;

  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const hops = fwd
      .split(",")
      .map((h) => h.trim())
      .filter(Boolean);
    const nearest = hops[hops.length - 1];
    if (nearest) return nearest;
  }

  return "unknown";
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export function checkRateLimit(
  rule: RateLimitRule,
  key: string,
  now: number = Date.now()
): RateLimitResult {
  sweep(now);
  const k = `${rule.name}:${key}`;
  let b = store.get(k);
  if (!b || b.resetAt <= now) {
    b = { count: 0, resetAt: now + rule.windowMs };
    store.set(k, b);
  }
  b.count += 1;
  const ok = b.count <= rule.limit;
  return {
    ok,
    remaining: Math.max(0, rule.limit - b.count),
    retryAfterSeconds: Math.max(1, Math.ceil((b.resetAt - now) / 1000)),
  };
}

function enabled(): boolean {
  return process.env.NODE_ENV !== "test" || process.env.RATE_LIMIT_IN_TESTS === "1";
}

/**
 * Route helper. Returns a 429 response when the caller is over the limit,
 * otherwise undefined. `extraKey` lets a route also limit per identifier
 * (e.g. the target email) in addition to per IP.
 */
export function rateLimitResponse(
  rule: RateLimitRule,
  headers: Headers,
  extraKey?: string
): NextResponse | undefined {
  if (!enabled()) return undefined;
  const keys = [clientIp(headers)];
  if (extraKey) keys.push(`id:${extraKey}`);
  for (const key of keys) {
    const r = checkRateLimit(rule, key);
    if (!r.ok) {
      return NextResponse.json(
        { error: "Too many requests. Please wait a few minutes and try again." },
        { status: 429, headers: { "Retry-After": String(r.retryAfterSeconds) } }
      );
    }
  }
  return undefined;
}

/** Test hook. */
export function resetRateLimits() {
  store.clear();
  lastSweep = 0;
}

const FIFTEEN_MIN = 15 * 60 * 1000;
const ONE_HOUR = 60 * 60 * 1000;

export const RATE_LIMITS = {
  /** Outbound mail on demand: tight. */
  sendMagicLink: { name: "send-magic-link", limit: 5, windowMs: FIFTEEN_MIN },
  changeEmail: { name: "change-email", limit: 5, windowMs: ONE_HOUR },
  teamInvite: { name: "team-invite", limit: 10, windowMs: ONE_HOUR },
  /** Enumeration surface: looser, but bounded. */
  checkEmail: { name: "check-email", limit: 30, windowMs: FIFTEEN_MIN },
  /** CPU + mail: per IP. */
  codonSubmit: { name: "codon-submit", limit: 10, windowMs: ONE_HOUR },
  /** Creates a record the team has to triage by hand: bound it per IP. */
  quoteSubmit: { name: "quote-submit", limit: 5, windowMs: ONE_HOUR },
  /**
   * Checkout sends a confirmation and can finalize a real Stripe invoice, so
   * it is a mail and money endpoint, not just a read. Looser than the auth
   * limits because a customer legitimately retries a declined card or fixes
   * an address, but bounded per IP and per customer address (AUDIT H63).
   */
  checkout: { name: "checkout", limit: 15, windowMs: ONE_HOUR },
  /**
   * Every miss spends a metered ShipStation request, and the endpoint is
   * public and unauthenticated (AUDIT M81). Generous, because the checkout
   * page re-quotes on every change to city, state, zip and country, and a
   * whole institution can share one address behind NAT — but bounded, since
   * exhausting the ShipStation allowance does not show up as an error. It
   * shows up as every later checkout falling back to SHIPPING_PENDING_QUOTE,
   * i.e. real orders quietly shipping unpriced.
   */
  shippingRates: { name: "shipping-rates", limit: 60, windowMs: ONE_HOUR },
} as const satisfies Record<string, RateLimitRule>;
