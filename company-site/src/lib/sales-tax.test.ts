import { describe, it, expect } from "vitest";
import {
  CA_SALES_TAX_PERCENT,
  isCaliforniaSale,
  salesTaxCents,
} from "./sales-tax";

describe("CA_SALES_TAX_PERCENT", () => {
  it("is the seller's location rate, not a destination rate", () => {
    // Stripe Tax would source to the buyer's district — San Marcos is 8.75%.
    // This constant exists so the collected rate is a deliberate choice.
    expect(CA_SALES_TAX_PERCENT).toBe(7.75);
  });
});

describe("isCaliforniaSale", () => {
  it("is true for a California destination", () => {
    expect(isCaliforniaSale({ country: "US", state: "CA" })).toBe(true);
  });

  it("is false elsewhere in the US — no nexus, not a zero rate", () => {
    expect(isCaliforniaSale({ country: "US", state: "MA" })).toBe(false);
    expect(isCaliforniaSale({ country: "US", state: "NY" })).toBe(false);
  });

  it("does not mistake Canada for California", () => {
    expect(isCaliforniaSale({ country: "CA", state: "CA" })).toBe(false);
    expect(isCaliforniaSale({ country: "CA", state: "ON" })).toBe(false);
  });

  it("tolerates case and padding, since not every caller sends ISO codes", () => {
    expect(isCaliforniaSale({ country: "us", state: "ca" })).toBe(true);
    expect(isCaliforniaSale({ country: " US ", state: " Ca " })).toBe(true);
  });

  it("is false when there is no address to judge", () => {
    expect(isCaliforniaSale(null)).toBe(false);
    expect(isCaliforniaSale(undefined)).toBe(false);
    expect(isCaliforniaSale({})).toBe(false);
    expect(isCaliforniaSale({ country: "US" })).toBe(false);
  });
});

describe("salesTaxCents", () => {
  const CA = { country: "US", state: "CA" };

  it("charges the seller's rate on a California sale", () => {
    expect(salesTaxCents(12500, CA)).toBe(969); // 7.75% of $125.00
    expect(salesTaxCents(50000, CA)).toBe(3875);
  });

  it("does not charge the buyer's district rate", () => {
    // San Marcos at 8.75% would be 1094. Collecting that would be money the
    // customer does not owe, remitted to a district we do not report to.
    expect(salesTaxCents(12500, CA)).not.toBe(1094);
  });

  it("charges nothing outside California", () => {
    expect(salesTaxCents(12500, { country: "US", state: "MA" })).toBe(0);
    expect(salesTaxCents(12500, { country: "GB" })).toBe(0);
    expect(salesTaxCents(12500, null)).toBe(0);
  });

  it("rounds to whole cents", () => {
    // 7.75% of 1 cent is a fraction; money has to land on an integer.
    const tax = salesTaxCents(1001, CA);
    expect(Number.isInteger(tax)).toBe(true);
    expect(tax).toBe(78); // 77.5775 -> 78
  });

  it("is zero for a zero or nonsensical amount", () => {
    expect(salesTaxCents(0, CA)).toBe(0);
    expect(salesTaxCents(-500, CA)).toBe(0);
    expect(salesTaxCents(NaN, CA)).toBe(0);
  });

  it("taxes only what it is given, so callers must exclude shipping", () => {
    // The function cannot tell goods from delivery; California does not tax
    // separately stated shipping, so the caller passes goods alone.
    const goods = 12500;
    const shipping = 2000;
    expect(salesTaxCents(goods, CA)).toBeLessThan(
      salesTaxCents(goods + shipping, CA)
    );
  });
});
