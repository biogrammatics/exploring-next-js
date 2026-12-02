import { describe, it, expect } from "vitest";
import {
  COUNTRIES,
  US_STATES,
  CA_PROVINCES,
  AU_STATES,
  normalizeCountry,
  normalizeSubdivision,
  normalizePostalCode,
  validateAddress,
  subdivisionLabel,
  postalCodeLabel,
  requiresPostalCode,
  countryName,
} from "./address";

const CARLSBAD = {
  name: "A Scientist",
  address1: "1 Lab Way",
  city: "Carlsbad",
  state: "CA",
  zip: "92008",
  country: "US",
};

describe("country and subdivision tables", () => {
  it("has unique, well-formed ISO country codes sorted by name", () => {
    const codes = COUNTRIES.map((c) => c.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const c of COUNTRIES) expect(c.code).toMatch(/^[A-Z]{2}$/);
    const names = COUNTRIES.map((c) => c.name);
    expect([...names].sort((a, b) => a.localeCompare(b))).toEqual(names);
  });

  it("covers all 50 states plus DC and the five territories", () => {
    expect(US_STATES).toHaveLength(56);
    for (const code of ["CA", "NY", "TX", "DC", "PR", "GU", "VI", "AS", "MP"]) {
      expect(US_STATES.some((s) => s.code === code)).toBe(true);
    }
  });

  it("covers all Canadian provinces and Australian states", () => {
    expect(CA_PROVINCES).toHaveLength(13);
    expect(AU_STATES).toHaveLength(8);
  });
});

describe("normalizeCountry", () => {
  it("accepts the code in any case", () => {
    expect(normalizeCountry("us")).toBe("US");
    expect(normalizeCountry(" De ")).toBe("DE");
  });
  it("accepts the English name", () => {
    expect(normalizeCountry("United States")).toBe("US");
    expect(normalizeCountry("united kingdom")).toBe("GB");
  });
  it("accepts common informal spellings", () => {
    expect(normalizeCountry("USA")).toBe("US");
    expect(normalizeCountry("U.S.A.")).toBe("US");
    expect(normalizeCountry("UK")).toBe("GB");
  });
  it("returns null for anything it cannot place", () => {
    expect(normalizeCountry("Atlantis")).toBeNull();
    expect(normalizeCountry("")).toBeNull();
    expect(normalizeCountry(null)).toBeNull();
    expect(normalizeCountry(42)).toBeNull();
  });
});

describe("normalizeSubdivision", () => {
  // The C62 regression: every one of these must resolve to CA, because each
  // used to pass validation and then fail the tax rule's `state === "CA"`.
  it.each(["CA", "ca", " Ca ", "California", "california", "CALIFORNIA", "Calif.", "Calif"])(
    "resolves %s to CA for the US",
    (input) => {
      expect(normalizeSubdivision("US", input)).toBe("CA");
    }
  );

  it("resolves provinces and Australian states", () => {
    expect(normalizeSubdivision("CA", "Ontario")).toBe("ON");
    expect(normalizeSubdivision("CA", "qc")).toBe("QC");
    expect(normalizeSubdivision("AU", "New South Wales")).toBe("NSW");
    expect(normalizeSubdivision("AU", "vic")).toBe("VIC");
  });

  it("does not resolve an ambiguous prefix", () => {
    // "New" prefixes four states; guessing one would be worse than asking.
    expect(normalizeSubdivision("US", "New")).toBeNull();
  });

  it("returns null for an unrecognised value where a list exists", () => {
    expect(normalizeSubdivision("US", "Califa")).toBeNull();
    expect(normalizeSubdivision("US", "XX")).toBeNull();
    expect(normalizeSubdivision("US", "")).toBeNull();
  });

  it("passes free text through for a country with no list", () => {
    expect(normalizeSubdivision("DE", "Bayern")).toBe("Bayern");
    expect(normalizeSubdivision("GB", " Oxfordshire ")).toBe("Oxfordshire");
    expect(normalizeSubdivision("JP", "")).toBe("");
  });

  it("keeps same-code subdivisions in different countries apart", () => {
    // "CA" is California in the US and nothing in Canada; "SA" is South
    // Australia in AU and Saudi Arabia as a country code.
    expect(normalizeSubdivision("US", "CA")).toBe("CA");
    expect(normalizeSubdivision("CA", "CA")).toBeNull();
    expect(normalizeSubdivision("AU", "SA")).toBe("SA");
  });
});

describe("normalizePostalCode", () => {
  it("upper-cases outside the US and collapses spacing", () => {
    expect(normalizePostalCode("CA", " k1a 0b1 ")).toBe("K1A 0B1");
    expect(normalizePostalCode("GB", "sw1a  1aa")).toBe("SW1A 1AA");
    expect(normalizePostalCode("US", " 92008 ")).toBe("92008");
  });
});

describe("labels", () => {
  it("names the subdivision field the way each country does", () => {
    expect(subdivisionLabel("US")).toBe("State");
    expect(subdivisionLabel("CA")).toBe("Province");
    expect(subdivisionLabel("JP")).toBe("Prefecture");
    expect(subdivisionLabel("DE")).toBe("State / Province / Region");
  });
  it("names the postal field the way each country does", () => {
    expect(postalCodeLabel("US")).toBe("ZIP code");
    expect(postalCodeLabel("GB")).toBe("Postcode");
    expect(postalCodeLabel("IE")).toBe("Eircode");
    expect(postalCodeLabel("DE")).toBe("Postal code");
  });
  it("knows which countries have no postal codes", () => {
    expect(requiresPostalCode("AE")).toBe(false);
    expect(requiresPostalCode("HK")).toBe(false);
    expect(requiresPostalCode("US")).toBe(true);
  });
  it("falls back to the code for an unknown country name", () => {
    expect(countryName("US")).toBe("United States");
    expect(countryName("ZZ")).toBe("ZZ");
  });
});

describe("validateAddress", () => {
  it("accepts a complete US address and returns codes", () => {
    const result = validateAddress(CARLSBAD);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.address.country).toBe("US");
      expect(result.address.state).toBe("CA");
      expect(result.address.zip).toBe("92008");
    }
  });

  // C62 itself: the spelled-out state must normalise, not slip through as a
  // value the tax rule will fail to match.
  it("normalises a spelled-out state so tax cannot be skipped", () => {
    const result = validateAddress({ ...CARLSBAD, state: "California" });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.address.state).toBe("CA");
  });

  it("rejects an unrecognised US state instead of passing it through", () => {
    const result = validateAddress({ ...CARLSBAD, state: "Califnoria" });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => /not a state we recognise/i.test(e))).toBe(true);
    }
  });

  it("rejects an unknown country", () => {
    const result = validateAddress({ ...CARLSBAD, country: "Atlantis" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors[0]).toMatch(/do not recognise/);
  });

  it("requires a ZIP in the right shape for the US", () => {
    expect(validateAddress({ ...CARLSBAD, zip: "9200" }).ok).toBe(false);
    expect(validateAddress({ ...CARLSBAD, zip: "92008-1234" }).ok).toBe(true);
    expect(validateAddress({ ...CARLSBAD, zip: "ABCDE" }).ok).toBe(false);
  });

  it("validates Canadian postal codes and provinces together", () => {
    const ok = validateAddress({
      name: "A Scientist", address1: "1 Lab Way", city: "Toronto",
      state: "Ontario", zip: "k1a 0b1", country: "Canada",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.address.country).toBe("CA");
      expect(ok.address.state).toBe("ON");
      expect(ok.address.zip).toBe("K1A 0B1");
    }
    expect(validateAddress({
      name: "A", address1: "1 St", city: "Toronto",
      state: "ON", zip: "NOTAPOSTCODE", country: "CA",
    }).ok).toBe(false);
  });

  it("accepts an international address with free-text region", () => {
    const result = validateAddress({
      name: "Eine Wissenschaftlerin", address1: "Haupt 1", city: "München",
      state: "Bayern", zip: "80331", country: "DE",
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.address.state).toBe("Bayern");
  });

  it("accepts an address in a country with no postal code", () => {
    const result = validateAddress({
      name: "A Scientist", address1: "1 Science Park", city: "Dubai",
      state: "", zip: "", country: "AE",
    });
    expect(result.ok).toBe(true);
  });

  it("does not require a region where the carrier does not", () => {
    const result = validateAddress({
      name: "A Scientist", address1: "1 High St", city: "London",
      state: "", zip: "SW1A 1AA", country: "GB",
    });
    expect(result.ok).toBe(true);
  });

  it("reports every missing field at once rather than one at a time", () => {
    const result = validateAddress({ country: "US" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.length).toBeGreaterThanOrEqual(4);
  });

  it("treats a US territory as US but not as California", () => {
    const result = validateAddress({
      ...CARLSBAD, city: "San Juan", state: "PR", zip: "00901",
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.address.country).toBe("US");
      expect(result.address.state).toBe("PR");
    }
  });
});
