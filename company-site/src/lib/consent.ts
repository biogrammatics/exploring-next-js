/**
 * Cookie consent: the single source of truth for what this site stores, what
 * is optional, and what the visitor has agreed to.
 *
 * The cookie policy page, the consent banner, and the script gate all render
 * from the data in this file. That coupling is the point. The page this
 * replaced was unmodified create-next-app boilerplate: it described Google
 * Analytics cookies, marketing/ad-targeting cookies, and a preferences UI,
 * none of which existed. A policy that is generated from the same constants
 * that drive the actual gate cannot drift from it again.
 *
 * So: nothing here is aspirational. If you add a tracker, add it here, and the
 * banner, the toggle, and the published policy follow in one step.
 */

/**
 * Strictly-necessary under ePrivacy, so it is set without consent — a record
 * of a consent decision is exempt, and there is no way to honour "no" without
 * remembering it.
 */
export const CONSENT_COOKIE = "cookie_consent";

/**
 * Bump when the meaning of a stored decision changes — a new category, a
 * wider purpose for an existing one — and every visitor is asked again once.
 * Stored decisions carrying any other version are discarded, exactly as
 * SESSION_AUTH_VERSION invalidates Session rows.
 *
 * Do not bump for copy edits. Re-prompting people who already answered is a
 * real cost, and an unnecessary prompt teaches them to dismiss the next one.
 */
export const CONSENT_VERSION = 1;

/**
 * Six months, following CNIL's guidance on how long a consent decision should
 * stand before being sought again. The decision is re-stamped on every change,
 * not extended on every visit: silence is not renewed consent.
 */
export const CONSENT_MAX_AGE_SECONDS = 180 * 24 * 60 * 60;

export type ConsentCategoryId = "analytics";

export interface ConsentCategory {
  id: ConsentCategoryId;
  label: string;
  /** Shown beside the toggle, and on the policy page. Plain language. */
  summary: string;
  /** Exactly what gets stored, named, for the policy page's table. */
  stores: string;
  /** How long the stored items last, for the same table. */
  lifetime: string;
  /**
   * Cookie name prefixes to delete when this category is switched off. A
   * script already loaded in this tab cannot be unloaded, so withdrawal
   * sweeps the cookies now and the gate keeps the script from returning on
   * the next page load.
   */
  cookiePrefixes: readonly string[];
  /**
   * Whether the technology behind this category is actually wired up in this
   * deployment. A category that is not configured is never offered and never
   * prompted for — see `availableCategories`.
   */
  configured: () => boolean;
  /**
   * Told the already-running script to stop, before its cookies are swept.
   * Called in the browser only, and only while the category is not granted,
   * so it must tolerate the script being absent.
   */
  onRevoke?: () => void;
}

/**
 * `NEXT_PUBLIC_` values are inlined at build time, so these have to be written
 * as literal property accesses; a computed lookup would read as undefined in
 * the browser bundle.
 */
function analyticsConfigured(): boolean {
  return Boolean(process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID);
}

/**
 * Lets the banner and preferences UI be exercised locally without wiring a
 * real analytics property. Never set it in production: it would ask visitors
 * to consent to something that is not there.
 */
function consentPreview(): boolean {
  return process.env.NEXT_PUBLIC_CONSENT_PREVIEW === "1";
}

export const CONSENT_CATEGORIES: readonly ConsentCategory[] = [
  {
    id: "analytics",
    label: "Analytics",
    summary:
      "Counts visits and shows us which pages people read, so we know which parts of the catalogue and which services pages are worth expanding.",
    stores: "Google Analytics (_ga, _ga_*)",
    lifetime: "Up to 2 years",
    cookiePrefixes: ["_ga", "_gid", "_gat"],
    configured: () => analyticsConfigured() || consentPreview(),
    onRevoke: () => {
      // Sweeping the cookies is not enough on its own. gtag.js cannot be
      // unloaded from a tab it is already running in, and it re-creates
      // `_ga_*` within a second or two of the sweep — measured, not assumed.
      // GA4 does honour a runtime consent update, so tell it to stop first
      // and then sweep; the gate keeps it from loading again after that.
      const gtag = (window as { gtag?: (...args: unknown[]) => void }).gtag;
      gtag?.("consent", "update", {
        analytics_storage: "denied",
        ad_storage: "denied",
        ad_user_data: "denied",
        ad_personalization: "denied",
      });
    },
  },
];

/** Everything this site stores without asking, because it cannot work otherwise. */
export interface EssentialItem {
  name: string;
  kind: "Cookie" | "Local storage";
  purpose: string;
  lifetime: string;
}

export const ESSENTIAL_STORAGE: readonly EssentialItem[] = [
  {
    name: CONSENT_COOKIE,
    kind: "Cookie",
    purpose: "Remembers your answer to the cookie question, so you are not asked again.",
    lifetime: "6 months",
  },
  {
    name: "authjs.session-token",
    kind: "Cookie",
    purpose:
      "Keeps you signed in after you follow a sign-in link. Only set once you sign in, and readable only by our server, never by scripts.",
    lifetime: "Until you sign out",
  },
  {
    name: "shopping-cart",
    kind: "Local storage",
    purpose:
      "Holds the contents of your cart in your own browser so it survives a reload. Never sent to us until you check out.",
    lifetime: "Until you clear it or empty the cart",
  },
];

export interface ThirdParty {
  name: string;
  when: string;
  policyUrl: string;
}

export const THIRD_PARTIES: readonly ThirdParty[] = [
  {
    name: "Stripe",
    when:
      "Only when you proceed to payment. Checkout happens on Stripe's own pages, where Stripe sets its own cookies for fraud prevention. We do not load Stripe on any other page.",
    policyUrl: "https://stripe.com/privacy",
  },
];

export type Consent = Record<ConsentCategoryId, boolean>;

/** Categories whose technology is actually present in this deployment. */
export function availableCategories(): ConsentCategory[] {
  return CONSENT_CATEGORIES.filter((category) => category.configured());
}

/**
 * True when there is anything optional to ask about. When this is false the
 * banner never appears — there is nothing to consent to, and a prompt that
 * does nothing is the same dishonesty as a policy describing cookies that are
 * not set.
 */
export function hasOptionalStorage(): boolean {
  return availableCategories().length > 0;
}

export function denyAll(): Consent {
  const consent = {} as Consent;
  for (const category of CONSENT_CATEGORIES) consent[category.id] = false;
  return consent;
}

export function grantAll(): Consent {
  const consent = {} as Consent;
  for (const category of CONSENT_CATEGORIES) consent[category.id] = true;
  return consent;
}

/**
 * `1:analytics` — version, then the granted categories. A decision with
 * nothing granted serialises to `1:`, which is meaningfully different from no
 * cookie at all: it records a "no" rather than an unanswered question.
 */
export function serializeConsent(consent: Consent): string {
  const granted = CONSENT_CATEGORIES.filter((category) => consent[category.id]).map(
    (category) => category.id,
  );
  return `${CONSENT_VERSION}:${granted.join(",")}`;
}

/**
 * Returns null when there is no usable decision — absent, malformed, or
 * written under a different CONSENT_VERSION — which the UI reads as "ask".
 * Anything not explicitly granted comes back denied, so a category added to
 * the code but missing from an old cookie is off rather than silently on.
 */
export function parseConsent(raw: string | null | undefined): Consent | null {
  if (!raw) return null;

  const separator = raw.indexOf(":");
  if (separator === -1) return null;

  if (Number(raw.slice(0, separator)) !== CONSENT_VERSION) return null;

  const granted = new Set(
    raw
      .slice(separator + 1)
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean),
  );

  const consent = denyAll();
  for (const category of CONSENT_CATEGORIES) {
    if (granted.has(category.id)) consent[category.id] = true;
  }
  return consent;
}
