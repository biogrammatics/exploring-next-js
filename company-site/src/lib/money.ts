/**
 * Money formatting, in one place.
 *
 * Prices are stored throughout as integer cents, and `formatPrice` was
 * copy-pasted into 21 components before this existed. Two variants had already
 * drifted: `admin/vectors/page.tsx` and `admin/strains/page.tsx` guard with
 * `if (!cents) return "—"`, which also catches 0, so a genuinely free item
 * renders as a dash rather than $0.00. New code should import from here;
 * the existing copies are a separate cleanup.
 */

/** Cents to a display string: 125000 -> "$1,250.00". */
export function formatUsd(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

/**
 * Cents to a display string, or a dash when there is genuinely no price.
 *
 * Distinguishes absent from zero, which is the bug in the drifted copies:
 * null means "not priced", 0 means "free", and they should not render alike.
 */
export function formatUsdOrDash(cents: number | null | undefined): string {
  return cents === null || cents === undefined ? "—" : formatUsd(cents);
}
