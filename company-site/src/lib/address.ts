/**
 * Postal addresses: the one place that knows what a country is called, which
 * of its subdivisions exist, and what its postal code looks like.
 *
 * ## Why this module exists
 *
 * The state field used to be free text. `isCaliforniaSale` matched the string
 * `"CA"`, so a San Diego customer who typed "California" was charged no sales
 * tax at all — on a $1,000 order that is $77.50 the seller still owes
 * (AUDIT C62). The same free text went to the carrier, where an unrecognised
 * region silently degrades a rate quote.
 *
 * The fix is not a tidier regex in the tax code. It is that an address stops
 * being four strings a customer typed and becomes a value the server has
 * validated against a known list, so that every consumer downstream — tax,
 * carrier, invoice, label — reads the same codes.
 *
 * ## The rules this encodes
 *
 * 1. **Country is always an ISO 3166-1 alpha-2 code.** Stored and transmitted
 *    as the code, displayed as the name.
 * 2. **Subdivisions are codes where we have a list, free text where we do
 *    not.** The US, Canada and Australia have authoritative short lists that
 *    carriers expect; most countries do not, and inventing one would reject
 *    valid addresses. `REQUIRES_SUBDIVISION` says which is which.
 * 3. **Normalisation accepts what people actually type.** "California",
 *    "california" and "Calif." all resolve to `CA`, because rejecting them
 *    outright would be a worse experience than the bug we are fixing. What
 *    must never happen is accepting them and then treating them as *not*
 *    California.
 * 4. **An unrecognised subdivision in a country we have a list for is an
 *    error**, never a silent pass. That is the C62 lesson: the failure mode
 *    of "I don't recognise this" must be a message, not a $0 tax line.
 *
 * Keep this module free of server-only imports: the checkout form renders its
 * dropdowns from the same tables the server validates against, which is the
 * only way the two cannot drift.
 */

export interface Country {
  /** ISO 3166-1 alpha-2. */
  code: string;
  name: string;
}

/**
 * Countries offered at checkout.
 *
 * Deliberately curated rather than the full ISO list: every entry here is a
 * country we are willing to ship live biological material to, which is a
 * business and export-control decision, not a technical one. Adding a country
 * is a one-line change; removing one should be deliberate. Sorted by name,
 * which is also the order the dropdown renders.
 */
export const COUNTRIES: readonly Country[] = [
  { code: "AR", name: "Argentina" },
  { code: "AU", name: "Australia" },
  { code: "AT", name: "Austria" },
  { code: "BD", name: "Bangladesh" },
  { code: "BE", name: "Belgium" },
  { code: "BR", name: "Brazil" },
  { code: "BG", name: "Bulgaria" },
  { code: "CA", name: "Canada" },
  { code: "CL", name: "Chile" },
  { code: "CN", name: "China" },
  { code: "CO", name: "Colombia" },
  { code: "CR", name: "Costa Rica" },
  { code: "HR", name: "Croatia" },
  { code: "CY", name: "Cyprus" },
  { code: "CZ", name: "Czechia" },
  { code: "DK", name: "Denmark" },
  { code: "EG", name: "Egypt" },
  { code: "EE", name: "Estonia" },
  { code: "FI", name: "Finland" },
  { code: "FR", name: "France" },
  { code: "DE", name: "Germany" },
  { code: "GR", name: "Greece" },
  { code: "HK", name: "Hong Kong SAR China" },
  { code: "HU", name: "Hungary" },
  { code: "IS", name: "Iceland" },
  { code: "IN", name: "India" },
  { code: "ID", name: "Indonesia" },
  { code: "IE", name: "Ireland" },
  { code: "IL", name: "Israel" },
  { code: "IT", name: "Italy" },
  { code: "JP", name: "Japan" },
  { code: "JO", name: "Jordan" },
  { code: "KE", name: "Kenya" },
  { code: "KW", name: "Kuwait" },
  { code: "LV", name: "Latvia" },
  { code: "LT", name: "Lithuania" },
  { code: "LU", name: "Luxembourg" },
  { code: "MY", name: "Malaysia" },
  { code: "MT", name: "Malta" },
  { code: "MX", name: "Mexico" },
  { code: "MA", name: "Morocco" },
  { code: "NL", name: "Netherlands" },
  { code: "NZ", name: "New Zealand" },
  { code: "NG", name: "Nigeria" },
  { code: "NO", name: "Norway" },
  { code: "PK", name: "Pakistan" },
  { code: "PA", name: "Panama" },
  { code: "PE", name: "Peru" },
  { code: "PH", name: "Philippines" },
  { code: "PL", name: "Poland" },
  { code: "PT", name: "Portugal" },
  { code: "QA", name: "Qatar" },
  { code: "RO", name: "Romania" },
  { code: "SA", name: "Saudi Arabia" },
  { code: "RS", name: "Serbia" },
  { code: "SG", name: "Singapore" },
  { code: "SK", name: "Slovakia" },
  { code: "SI", name: "Slovenia" },
  { code: "ZA", name: "South Africa" },
  { code: "KR", name: "South Korea" },
  { code: "ES", name: "Spain" },
  { code: "SE", name: "Sweden" },
  { code: "CH", name: "Switzerland" },
  { code: "TW", name: "Taiwan" },
  { code: "TH", name: "Thailand" },
  { code: "TN", name: "Tunisia" },
  { code: "TR", name: "Türkiye" },
  { code: "AE", name: "United Arab Emirates" },
  { code: "GB", name: "United Kingdom" },
  { code: "US", name: "United States" },
  { code: "UY", name: "Uruguay" },
  { code: "VN", name: "Vietnam" },
];

const COUNTRY_BY_CODE = new Map(COUNTRIES.map((c) => [c.code, c]));
const COUNTRY_BY_NAME = new Map(
  COUNTRIES.map((c) => [c.name.toUpperCase(), c.code])
);

export interface Subdivision {
  /** The code carriers and tax rules expect, e.g. "CA", "ON", "NSW". */
  code: string;
  name: string;
}

/**
 * US states, DC, and the five inhabited territories.
 *
 * Territories matter here: they carry country code `US` but are not states,
 * so `PR` must not pick up California sales tax and a carrier quote to `GU`
 * is an international-style service despite the US country code.
 */
export const US_STATES: readonly Subdivision[] = [
  { code: "AL", name: "Alabama" },
  { code: "AK", name: "Alaska" },
  { code: "AZ", name: "Arizona" },
  { code: "AR", name: "Arkansas" },
  { code: "CA", name: "California" },
  { code: "CO", name: "Colorado" },
  { code: "CT", name: "Connecticut" },
  { code: "DE", name: "Delaware" },
  { code: "DC", name: "District of Columbia" },
  { code: "FL", name: "Florida" },
  { code: "GA", name: "Georgia" },
  { code: "HI", name: "Hawaii" },
  { code: "ID", name: "Idaho" },
  { code: "IL", name: "Illinois" },
  { code: "IN", name: "Indiana" },
  { code: "IA", name: "Iowa" },
  { code: "KS", name: "Kansas" },
  { code: "KY", name: "Kentucky" },
  { code: "LA", name: "Louisiana" },
  { code: "ME", name: "Maine" },
  { code: "MD", name: "Maryland" },
  { code: "MA", name: "Massachusetts" },
  { code: "MI", name: "Michigan" },
  { code: "MN", name: "Minnesota" },
  { code: "MS", name: "Mississippi" },
  { code: "MO", name: "Missouri" },
  { code: "MT", name: "Montana" },
  { code: "NE", name: "Nebraska" },
  { code: "NV", name: "Nevada" },
  { code: "NH", name: "New Hampshire" },
  { code: "NJ", name: "New Jersey" },
  { code: "NM", name: "New Mexico" },
  { code: "NY", name: "New York" },
  { code: "NC", name: "North Carolina" },
  { code: "ND", name: "North Dakota" },
  { code: "OH", name: "Ohio" },
  { code: "OK", name: "Oklahoma" },
  { code: "OR", name: "Oregon" },
  { code: "PA", name: "Pennsylvania" },
  { code: "RI", name: "Rhode Island" },
  { code: "SC", name: "South Carolina" },
  { code: "SD", name: "South Dakota" },
  { code: "TN", name: "Tennessee" },
  { code: "TX", name: "Texas" },
  { code: "UT", name: "Utah" },
  { code: "VT", name: "Vermont" },
  { code: "VA", name: "Virginia" },
  { code: "WA", name: "Washington" },
  { code: "WV", name: "West Virginia" },
  { code: "WI", name: "Wisconsin" },
  { code: "WY", name: "Wyoming" },
  { code: "AS", name: "American Samoa" },
  { code: "GU", name: "Guam" },
  { code: "MP", name: "Northern Mariana Islands" },
  { code: "PR", name: "Puerto Rico" },
  { code: "VI", name: "U.S. Virgin Islands" },
];

export const CA_PROVINCES: readonly Subdivision[] = [
  { code: "AB", name: "Alberta" },
  { code: "BC", name: "British Columbia" },
  { code: "MB", name: "Manitoba" },
  { code: "NB", name: "New Brunswick" },
  { code: "NL", name: "Newfoundland and Labrador" },
  { code: "NT", name: "Northwest Territories" },
  { code: "NS", name: "Nova Scotia" },
  { code: "NU", name: "Nunavut" },
  { code: "ON", name: "Ontario" },
  { code: "PE", name: "Prince Edward Island" },
  { code: "QC", name: "Quebec" },
  { code: "SK", name: "Saskatchewan" },
  { code: "YT", name: "Yukon" },
];

export const AU_STATES: readonly Subdivision[] = [
  { code: "ACT", name: "Australian Capital Territory" },
  { code: "NSW", name: "New South Wales" },
  { code: "NT", name: "Northern Territory" },
  { code: "QLD", name: "Queensland" },
  { code: "SA", name: "South Australia" },
  { code: "TAS", name: "Tasmania" },
  { code: "VIC", name: "Victoria" },
  { code: "WA", name: "Western Australia" },
];

/**
 * Countries whose subdivision we can validate against a list. Everywhere else
 * the region field is free text, because no short authoritative list exists
 * that carriers agree on and a wrong guess rejects real addresses.
 */
const SUBDIVISIONS: Readonly<Record<string, readonly Subdivision[]>> = {
  US: US_STATES,
  CA: CA_PROVINCES,
  AU: AU_STATES,
};

/** Countries where the carrier requires a subdivision on the label. */
const REQUIRES_SUBDIVISION = new Set(["US", "CA", "AU"]);

/**
 * Countries with no postal code system in general use. Requiring one here
 * forces customers to invent a value, which is worse than accepting none.
 */
const NO_POSTAL_CODE = new Set(["AE", "HK"]);

/** What to call the subdivision field, per country. */
export function subdivisionLabel(country: string): string {
  switch (country) {
    case "US":
      return "State";
    case "CA":
      return "Province";
    case "AU":
      return "State / Territory";
    case "GB":
      return "County";
    case "IE":
      return "County";
    case "JP":
      return "Prefecture";
    case "CN":
      return "Province";
    default:
      return "State / Province / Region";
  }
}

/** What to call the postal code field, per country. */
export function postalCodeLabel(country: string): string {
  switch (country) {
    case "US":
      return "ZIP code";
    case "GB":
    case "AU":
    case "NZ":
      return "Postcode";
    case "IE":
      return "Eircode";
    default:
      return "Postal code";
  }
}

export function countryName(code: string): string {
  return COUNTRY_BY_CODE.get(code)?.name ?? code;
}

export function subdivisionsFor(country: string): readonly Subdivision[] {
  return SUBDIVISIONS[country] ?? [];
}

export function hasSubdivisionList(country: string): boolean {
  return country in SUBDIVISIONS;
}

export function requiresSubdivision(country: string): boolean {
  return REQUIRES_SUBDIVISION.has(country);
}

export function requiresPostalCode(country: string): boolean {
  return !NO_POSTAL_CODE.has(country);
}

/**
 * Resolve whatever the caller supplied to an ISO country code, or null.
 *
 * Accepts the code in any case, and the English name, so an address imported
 * from elsewhere or typed by hand still resolves. Returns null rather than
 * guessing — the caller decides whether that is an error.
 */
export function normalizeCountry(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  const upper = trimmed.toUpperCase();
  if (COUNTRY_BY_CODE.has(upper)) return upper;
  const byName = COUNTRY_BY_NAME.get(upper);
  if (byName) return byName;
  // "U.S.", "USA", "U.S.A." and friends.
  const stripped = upper.replace(/[^A-Z]/g, "");
  if (stripped === "USA" || stripped === "US") return "US";
  if (stripped === "UK") return "GB";
  return null;
}

/** Punctuation and spacing a person might add to a region name. */
function subdivisionKey(value: string): string {
  return value.toUpperCase().replace(/[^A-Z]/g, "");
}

/**
 * Resolve a subdivision to its code for countries we have a list for.
 *
 * Accepts the code, the full name, and the common abbreviation formed by
 * truncating the name ("Calif." for California). For a country with no list,
 * returns the trimmed input unchanged — there is nothing to check it against.
 * Returns null only when a list exists and the value is not in it, which the
 * caller must treat as an error rather than as "no subdivision".
 */
export function normalizeSubdivision(
  country: string,
  input: unknown
): string | null {
  if (typeof input !== "string") return null;
  const trimmed = input.trim();
  const list = SUBDIVISIONS[country];

  if (!list) return trimmed;
  if (!trimmed) return null;

  const key = subdivisionKey(trimmed);
  for (const s of list) {
    if (subdivisionKey(s.code) === key) return s.code;
  }
  for (const s of list) {
    if (subdivisionKey(s.name) === key) return s.code;
  }
  // "Calif." -> California. Only accept a prefix that is unambiguous, so
  // "New" does not silently become New Hampshire.
  if (key.length >= 4) {
    const matches = list.filter((s) => subdivisionKey(s.name).startsWith(key));
    if (matches.length === 1) return matches[0].code;
  }
  return null;
}

const POSTAL_PATTERNS: Readonly<Record<string, RegExp>> = {
  US: /^\d{5}(-\d{4})?$/,
  CA: /^[ABCEGHJ-NPRSTVXY]\d[ABCEGHJ-NPRSTV-Z][ -]?\d[ABCEGHJ-NPRSTV-Z]\d$/i,
};

/**
 * Tidy a postal code for storage: trim, collapse inner spacing, upper-case
 * where the country's codes are alphanumeric.
 */
export function normalizePostalCode(country: string, input: unknown): string {
  if (typeof input !== "string") return "";
  const trimmed = input.trim().replace(/\s+/g, " ");
  return country === "US" ? trimmed : trimmed.toUpperCase();
}

export interface AddressInput {
  name?: unknown;
  address1?: unknown;
  address2?: unknown;
  city?: unknown;
  state?: unknown;
  zip?: unknown;
  country?: unknown;
}

export interface NormalizedAddress {
  name: string;
  address1: string;
  address2: string;
  city: string;
  /** Subdivision code where a list exists, trimmed free text otherwise. */
  state: string;
  zip: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
}

export type AddressValidation =
  | { ok: true; address: NormalizedAddress }
  | { ok: false; errors: string[] };

function str(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

const MAX_FIELD = 200;

/**
 * Validate and normalise a shipping address.
 *
 * The server calls this before using an address for tax, a carrier quote or
 * an invoice; the checkout form calls the same helpers to build its dropdowns.
 * Errors are phrased for the customer, because they are shown to them.
 */
export function validateAddress(input: AddressInput): AddressValidation {
  const errors: string[] = [];

  const country = normalizeCountry(input.country);
  if (!country) {
    const given = str(input.country);
    errors.push(
      given
        ? `We do not recognise "${given}" as a country we ship to. Choose one from the list.`
        : "Select a country."
    );
    // Everything below is country-dependent, so stop here.
    return { ok: false, errors };
  }

  const name = str(input.name);
  const address1 = str(input.address1);
  const address2 = str(input.address2);
  const city = str(input.city);

  if (!name) errors.push("Enter the recipient's name.");
  if (!address1) errors.push("Enter a street address.");
  if (!city) errors.push("Enter a city.");

  for (const [label, value] of [
    ["Name", name],
    ["Street address", address1],
    ["Address line 2", address2],
    ["City", city],
  ] as const) {
    if (value.length > MAX_FIELD) {
      errors.push(`${label} is too long; keep it under ${MAX_FIELD} characters.`);
    }
  }

  // ── Subdivision ───────────────────────────────────────────────────────
  // The C62 case. A country with a list gets a hard check: an unrecognised
  // value is an error the customer sees, never a silent pass that reaches the
  // tax rule as "not California".
  let state = "";
  const rawState = str(input.state);
  if (hasSubdivisionList(country)) {
    const resolved = normalizeSubdivision(country, rawState);
    if (resolved === null) {
      const label = subdivisionLabel(country).toLowerCase();
      errors.push(
        rawState
          ? `"${rawState}" is not a ${label} we recognise for ${countryName(country)}. Choose one from the list.`
          : `Select a ${label}.`
      );
    } else {
      state = resolved;
    }
  } else {
    if (requiresSubdivision(country) && !rawState) {
      errors.push(`Enter a ${subdivisionLabel(country).toLowerCase()}.`);
    }
    if (rawState.length > MAX_FIELD) {
      errors.push(`${subdivisionLabel(country)} is too long.`);
    }
    state = rawState;
  }

  // ── Postal code ───────────────────────────────────────────────────────
  const zip = normalizePostalCode(country, input.zip);
  const zipLabel = postalCodeLabel(country);
  if (requiresPostalCode(country)) {
    if (!zip) {
      errors.push(`Enter a ${zipLabel.toLowerCase()}.`);
    } else {
      const pattern = POSTAL_PATTERNS[country];
      if (pattern && !pattern.test(zip)) {
        errors.push(
          country === "US"
            ? "Enter a ZIP code as 5 digits, or 5+4 (for example 92008 or 92008-1234)."
            : `That ${zipLabel.toLowerCase()} does not look right for ${countryName(country)}.`
        );
      } else if (zip.length > 20) {
        errors.push(`${zipLabel} is too long.`);
      }
    }
  }

  if (errors.length > 0) return { ok: false, errors };

  return {
    ok: true,
    address: { name, address1, address2, city, state, zip, country },
  };
}
