import Stripe from "stripe";

export const STRIPE_API_VERSION = "2025-12-15.clover" as const;

/** Cached per key, so swapping the env in a test gets a fresh client. */
let cached: { key: string; client: Stripe } | null = null;

/**
 * The Stripe client, constructed on first use.
 *
 * Returns null when STRIPE_SECRET_KEY is unset instead of throwing, so a
 * module that needs Stripe can still be imported — and unit-tested — in an
 * environment with no keys.
 */
export function getStripe(): Stripe | null {
  const key = process.env.STRIPE_SECRET_KEY;
  if (!key) return null;
  if (cached?.key !== key) {
    cached = { key, client: new Stripe(key, { apiVersion: STRIPE_API_VERSION }) };
  }
  return cached.client;
}

function requireStripe(): Stripe {
  const client = getStripe();
  if (!client) {
    throw new Error(
      "STRIPE_SECRET_KEY is not set; no Stripe call can be made in this environment."
    );
  }
  return client;
}

/**
 * Drop-in replacement for the old eagerly-constructed client.
 *
 * This used to be `new Stripe(process.env.STRIPE_SECRET_KEY!)` at module
 * scope, which is audit finding L27: every module that transitively imported
 * it threw at import time without a key, so `npm run build` failed on a
 * machine with no secrets and route tests could not import their own handler.
 *
 * The proxy defers construction to the first property access. Callers keep
 * writing `stripe.checkout.sessions.create(...)` unchanged, but merely
 * importing the module now costs nothing and asserts nothing. Closes L27.
 */
export const stripe: Stripe = new Proxy({} as Stripe, {
  get(_target, prop, receiver) {
    const client = requireStripe() as unknown as Record<
      string | symbol,
      unknown
    >;
    const value = Reflect.get(client, prop, receiver);
    return typeof value === "function" ? value.bind(client) : value;
  },
  has(_target, prop) {
    return prop in (requireStripe() as unknown as object);
  },
});
