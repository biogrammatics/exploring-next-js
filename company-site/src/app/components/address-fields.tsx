"use client";

import {
  COUNTRIES,
  hasSubdivisionList,
  postalCodeLabel,
  requiresPostalCode,
  requiresSubdivision,
  subdivisionLabel,
  subdivisionsFor,
} from "@/lib/address";

/**
 * The address block, rendered from the same tables the server validates
 * against (`lib/address.ts`).
 *
 * Both the checkout form and the account profile form use this, so the two
 * cannot drift — and more importantly, the options a customer can pick are
 * generated from the list the server will check their answer against. The
 * free-text state field this replaces is AUDIT C62: typing "California"
 * instead of "CA" produced a valid-looking order with no sales tax on it.
 *
 * The form adapts per country rather than assuming a US shape:
 *
 *   - A country with a known subdivision list (US, Canada, Australia) gets a
 *     dropdown. Everywhere else gets a text field, because no short list
 *     exists that carriers agree on and a wrong guess rejects real addresses.
 *   - The field is named what the country names it: State, Province,
 *     Prefecture, County. Likewise ZIP code, Postcode, Eircode.
 *   - Countries with no postal code system (UAE, Hong Kong) do not ask for
 *     one, instead of forcing customers to invent a value.
 *
 * Client-side requirements here are a convenience. The server validates
 * independently and is the authority; see `validateAddress`.
 */

export interface AddressValue {
  address1: string;
  address2: string;
  city: string;
  state: string;
  zip: string;
  country: string;
}

interface Props {
  value: AddressValue;
  /** Receives the field name and its new value. */
  onFieldChange: (name: keyof AddressValue, value: string) => void;
  /** Mark street, city, region and postal code as required in the browser. */
  required?: boolean;
  /** Tailwind classes for inputs, so each host form keeps its own look. */
  inputClassName?: string;
  labelClassName?: string;
  /** Rendered under the country select, e.g. a shipping note. */
  countryHint?: string;
}

const DEFAULT_INPUT =
  "w-full px-3 py-2 border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500";
const DEFAULT_LABEL = "block text-sm font-medium text-gray-700 mb-1";

export function AddressFields({
  value,
  onFieldChange,
  required = false,
  inputClassName = DEFAULT_INPUT,
  labelClassName = DEFAULT_LABEL,
  countryHint,
}: Props) {
  const country = value.country || "US";
  const regionLabel = subdivisionLabel(country);
  const zipLabel = postalCodeLabel(country);
  const regionOptions = subdivisionsFor(country);
  const regionIsList = hasSubdivisionList(country);
  const regionRequired = required && requiresSubdivision(country);
  const wantsPostalCode = requiresPostalCode(country);

  /**
   * Changing country invalidates a subdivision chosen from the old country's
   * list — "CA" means California in the US and nothing in Canada. Clear it so
   * the customer picks again rather than submitting a stale code.
   */
  function handleCountryChange(next: string) {
    if (next !== country && (regionIsList || hasSubdivisionList(next))) {
      onFieldChange("state", "");
    }
    onFieldChange("country", next);
  }

  return (
    <>
      {/* Country first: it decides what the fields below are called and
          whether they are dropdowns, so asking for it last would make the
          form rearrange itself under the customer. */}
      <div>
        <label htmlFor="country" className={labelClassName}>
          Country {required && "*"}
        </label>
        <select
          id="country"
          name="country"
          value={country}
          onChange={(e) => handleCountryChange(e.target.value)}
          required={required}
          className={inputClassName}
          autoComplete="country"
        >
          {COUNTRIES.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name}
            </option>
          ))}
        </select>
        {countryHint && (
          <p className="text-sm text-gray-500 mt-1">{countryHint}</p>
        )}
      </div>

      <div>
        <label htmlFor="address1" className={labelClassName}>
          Street address {required && "*"}
        </label>
        <input
          type="text"
          id="address1"
          name="address1"
          value={value.address1}
          onChange={(e) => onFieldChange("address1", e.target.value)}
          required={required}
          className={inputClassName}
          autoComplete="address-line1"
        />
      </div>

      <div>
        <label htmlFor="address2" className={labelClassName}>
          Address line 2
        </label>
        <input
          type="text"
          id="address2"
          name="address2"
          value={value.address2}
          onChange={(e) => onFieldChange("address2", e.target.value)}
          placeholder="Building, lab, suite, etc. (optional)"
          className={inputClassName}
          autoComplete="address-line2"
        />
      </div>

      <div>
        <label htmlFor="city" className={labelClassName}>
          City {required && "*"}
        </label>
        <input
          type="text"
          id="city"
          name="city"
          value={value.city}
          onChange={(e) => onFieldChange("city", e.target.value)}
          required={required}
          className={inputClassName}
          autoComplete="address-level2"
        />
      </div>

      <div>
        <label htmlFor="state" className={labelClassName}>
          {regionLabel} {regionRequired && "*"}
        </label>
        {regionIsList ? (
          <select
            id="state"
            name="state"
            value={value.state}
            onChange={(e) => onFieldChange("state", e.target.value)}
            required={regionRequired}
            className={inputClassName}
            autoComplete="address-level1"
          >
            <option value="">Select a {regionLabel.toLowerCase()}</option>
            {regionOptions.map((s) => (
              <option key={s.code} value={s.code}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <input
            type="text"
            id="state"
            name="state"
            value={value.state}
            onChange={(e) => onFieldChange("state", e.target.value)}
            required={regionRequired}
            className={inputClassName}
            autoComplete="address-level1"
          />
        )}
      </div>

      {wantsPostalCode && (
        <div>
          <label htmlFor="zip" className={labelClassName}>
            {zipLabel} {required && "*"}
          </label>
          <input
            type="text"
            id="zip"
            name="zip"
            value={value.zip}
            onChange={(e) => onFieldChange("zip", e.target.value)}
            required={required}
            className={inputClassName}
            autoComplete="postal-code"
            inputMode={country === "US" ? "numeric" : "text"}
          />
        </div>
      )}
    </>
  );
}
