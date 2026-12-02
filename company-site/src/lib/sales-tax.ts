/**
 * Sales tax, in one place.
 *
 * Kept free of server-only imports so the checkout page can show the customer
 * the same number the server will charge. The client uses this for DISPLAY
 * only — checkout recomputes it server-side, exactly as it does for shipping,
 * so a tampered browser cannot change what is billed.
 */

import { normalizeCountry, normalizeSubdivision } from "./address";

/**
 * Rate applied to California orders, as a percentage.
 *
 * This is the rate at the BioGrammatics business location, NOT at the
 * customer's. California sources the district portion of sales tax to the
 * seller's location for a retailer not engaged in business in the buyer's
 * district, so a low-volume in-state seller collects and reports its own
 * location's rate on every California sale.
 *
 * That is why Stripe Tax is not used. Stripe sources US sales tax to the
 * destination, which for a San Marcos delivery added a district percentage
 * point this business is not required to collect and would have to remit to a
 * district it does not report to. Over-collecting is the worse error: the
 * money belongs to the customer.
 *
 * CHANGE THIS when the rate at the business location changes, or when the
 * business becomes engaged in business in other districts — at which point
 * destination sourcing applies and Stripe Tax becomes the right tool again.
 * Last confirmed 2026-12-01.
 */
export const CA_SALES_TAX_PERCENT = 7.75;

/** Display name on the invoice, and how the Stripe rate object is found. */
export const CA_TAX_RATE_NAME = "CA Sales Tax";

export interface TaxableDestination {
  country?: string | null;
  state?: string | null;
}

/**
 * Whether a destination makes this a California sale.
 *
 * Out-of-state orders are untaxed because there is no nexus to create an
 * obligation, not because the rate happens to be zero.
 *
 * The country and subdivision are resolved through `lib/address.ts` rather
 * than compared as strings. This used to be `state.toUpperCase() === "CA"`,
 * which meant a customer who typed "California" into the old free-text field
 * was charged no tax at all — $77.50 unbilled on a $1,000 order, which the
 * seller still owes (AUDIT C62). Checkout now validates the address before
 * it gets here, so this is defence in depth: an order assembled by any other
 * path still cannot dodge the rate by spelling the state out.
 */
export function isCaliforniaSale(
  destination: TaxableDestination | null | undefined
): boolean {
  if (!destination) return false;
  const country = normalizeCountry(destination.country);
  if (country !== "US") return false;
  return normalizeSubdivision("US", destination.state) === "CA";
}

/**
 * Tax owed on a taxable amount, in cents.
 *
 * `taxableCents` is the goods only. California does not tax separately stated
 * delivery, so shipping must not be included by the caller — this function
 * cannot tell what it has been handed.
 */
export function salesTaxCents(
  taxableCents: number,
  destination: TaxableDestination | null | undefined
): number {
  if (!isCaliforniaSale(destination)) return 0;
  if (!Number.isFinite(taxableCents) || taxableCents <= 0) return 0;
  return Math.round(taxableCents * (CA_SALES_TAX_PERCENT / 100));
}
