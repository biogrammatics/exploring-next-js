import { describe, it, expect } from "vitest";

import {
  shippingHoldReason,
  isHeldFromShipping,
  holdBlocksTransition,
  SHIPPING_PENDING_QUOTE,
} from "./order-status";

describe("shippingHoldReason", () => {
  it("holds an order whose shipping was never priced", () => {
    const reason = shippingHoldReason({
      shippingMethod: SHIPPING_PENDING_QUOTE,
      shippingCost: 0,
    });
    expect(reason).toMatch(/never priced/i);
  });

  it("releases an order with a real shipping service", () => {
    expect(
      shippingHoldReason({ shippingMethod: "FedEx Ground®", shippingCost: 2000 })
    ).toBeNull();
  });

  it("releases an order whose shipping was waived to zero on purpose", () => {
    // Zero is a decision someone made; the sentinel is an absence of one.
    expect(
      shippingHoldReason({ shippingMethod: "Collected by customer", shippingCost: 0 })
    ).toBeNull();
  });

  it("gives a reason a human can act on, not just a flag", () => {
    const reason = shippingHoldReason({
      shippingMethod: SHIPPING_PENDING_QUOTE,
      shippingCost: 0,
    })!;
    expect(reason.length).toBeGreaterThan(40);
    expect(reason).toMatch(/record the shipping/i);
  });
});

describe("isHeldFromShipping", () => {
  it("agrees with shippingHoldReason", () => {
    const held = { shippingMethod: SHIPPING_PENDING_QUOTE, shippingCost: 0 };
    const fine = { shippingMethod: "FedEx Ground®", shippingCost: 2000 };
    expect(isHeldFromShipping(held)).toBe(true);
    expect(isHeldFromShipping(fine)).toBe(false);
  });
});

describe("holdBlocksTransition", () => {
  it("blocks despatch and delivery", () => {
    expect(holdBlocksTransition("SHIPPED")).toBe(true);
    expect(holdBlocksTransition("DELIVERED")).toBe(true);
  });

  it("does not block picking, packing or cancelling", () => {
    // Work can continue while shipping is sorted out; it is handing the
    // parcel to a carrier that must not happen.
    expect(holdBlocksTransition("PROCESSING")).toBe(false);
    expect(holdBlocksTransition("CANCELLED")).toBe(false);
  });

  it("does not block any payment-derived state", () => {
    for (const s of ["PAID", "PAYMENT_FAILED", "REFUNDED", "DISPUTED"] as const) {
      expect(holdBlocksTransition(s)).toBe(false);
    }
  });
});
