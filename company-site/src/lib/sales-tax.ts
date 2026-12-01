/**
 * Sales tax, in one place.
 *
 * Kept free of server-only imports so the checkout page can show the customer
 * the same number the server will charge. The client uses this for DISPLAY
 * only — checkout recomputes it server-side, exactly as it does for shipping,
 * so a tampered browser cannot change what is billed.
 */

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
 * obligation, not because the rate happens to be zero. Comparison is
 * case-insensitive: the checkout form submits ISO codes, but an order
 * assembled elsewhere might not.
 */
export function isCaliforniaSale(
  destination: TaxableDestination | null | undefined
): boolean {
  if (!destination) return false;
  const country = destination.country?.trim().toUpperCase();
  const state = destination.state?.trim().toUpperCase();
  return country === "US" && state === "CA";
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
