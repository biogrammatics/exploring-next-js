import { describe, it, expect } from "vitest";
import {
  buildInvoiceLines,
  orderAddress,
  poCustomFields,
  resolveInvoiceEmail,
  resolveTermsDays,
  DEFAULT_PAYMENT_TERMS_DAYS,
  MAX_PO_NUMBER_LENGTH,
  SHIPPING_TAX_CODE,
  isCaliforniaSale,
  CA_SALES_TAX_PERCENT,
} from "./invoicing";
import { SHIPPING_PENDING_QUOTE } from "./order-status";

const order = (over: Partial<Parameters<typeof buildInvoiceLines>[0]> = {}) => ({
  shippingCost: 0,
  shippingMethod: null,
  items: [],
  vectorOrderItems: [],
  strainOrderItems: [],
  ...over,
});

describe("buildInvoiceLines", () => {
  it("bills all three item tables, not just generic products", () => {
    const lines = buildInvoiceLines(
      order({
        vectorOrderItems: [
          { id: "v", quantity: 1, price: 25000, vectorId: "v1", vector: { name: "pGAB1" } },
        ],
        strainOrderItems: [
          { id: "s", quantity: 1, price: 40000, strainId: "s1", strain: { name: "BG10" } },
        ],
        items: [
          { id: "p", quantity: 1, price: 1500, productId: "p1", product: { name: "Kit" } },
        ],
      })
    );
    expect(lines.map((l) => l.description)).toEqual(["pGAB1", "BG10", "Kit"]);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(66500);
  });

  it("bills the extended total and names the quantity, never a unit price", () => {
    const [line] = buildInvoiceLines(
      order({
        vectorOrderItems: [
          { id: "v", quantity: 3, price: 25000, vectorId: "v1", vector: { name: "pGAB1" } },
        ],
      })
    );
    // Re-deriving a unit price from the captured total risks a rounding drift
    // between what we charged and what the invoice says.
    expect(line.amount).toBe(75000);
    expect(line.description).toBe("pGAB1 (x3)");
  });

  it("adds shipping as its own line, named by the service", () => {
    const lines = buildInvoiceLines(
      order({ shippingCost: 4200, shippingMethod: "FedEx Priority Overnight" })
    );
    expect(lines).toEqual([
      {
        description: "Shipping: FedEx Priority Overnight",
        amount: 4200,
        // Delivery carries its own tax code: states tax shipping differently
        // from the goods shipped, and California generally does not tax
        // separately stated delivery at all.
        taxCode: SHIPPING_TAX_CODE,
      },
    ]);
  });

  it("omits shipping entirely when none was charged", () => {
    expect(buildInvoiceLines(order({ shippingCost: 0 }))).toEqual([]);
  });

  it("does not bill $0 shipping for an order whose shipping was never priced", () => {
    // SHIPPING_PENDING_QUOTE means shipping is still owed. Putting a zero line
    // on the invoice would quietly write the cost off.
    const lines = buildInvoiceLines(
      order({ shippingCost: 0, shippingMethod: SHIPPING_PENDING_QUOTE })
    );
    expect(lines).toEqual([]);
  });

  it("does not leak the sentinel onto a customer-visible invoice", () => {
    const lines = buildInvoiceLines(
      order({ shippingCost: 3000, shippingMethod: SHIPPING_PENDING_QUOTE })
    );
    expect(lines[0].description).toBe("Shipping: Shipping");
    expect(JSON.stringify(lines)).not.toContain(SHIPPING_PENDING_QUOTE);
  });
});

describe("resolveTermsDays", () => {
  it("prefers the caller, then the account, then the default", () => {
    expect(resolveTermsDays(15, 45)).toBe(15);
    expect(resolveTermsDays(null, 45)).toBe(45);
    expect(resolveTermsDays(null, null)).toBe(DEFAULT_PAYMENT_TERMS_DAYS);
  });

  it("falls back rather than billing on nonsense terms", () => {
    for (const bad of [0, -30, 1.5, NaN]) {
      expect(resolveTermsDays(bad, null)).toBe(DEFAULT_PAYMENT_TERMS_DAYS);
    }
  });
});

describe("resolveInvoiceEmail", () => {
  const ORDER = "scientist@lab.edu";

  it("prefers the address given for this order", async () => {
    expect(resolveInvoiceEmail(ORDER, "ap@lab.edu", "old-ap@lab.edu")).toBe(
      "ap@lab.edu"
    );
  });

  it("falls back to the address remembered on the account", () => {
    expect(resolveInvoiceEmail(ORDER, null, "ap@lab.edu")).toBe("ap@lab.edu");
  });

  it("falls back to the ordering address when neither is set", () => {
    expect(resolveInvoiceEmail(ORDER, null, null)).toBe(ORDER);
    expect(resolveInvoiceEmail(ORDER, "  ", "  ")).toBe(ORDER);
  });

  it("works for a guest, who has no account level at all", () => {
    // The middle level is simply absent rather than a special case.
    expect(resolveInvoiceEmail(ORDER, "ap@lab.edu")).toBe("ap@lab.edu");
    expect(resolveInvoiceEmail(ORDER, null)).toBe(ORDER);
  });

  it("normalizes, so Stripe does not accumulate case variants of one payer", () => {
    expect(resolveInvoiceEmail("X@LAB.EDU", null)).toBe("x@lab.edu");
    expect(resolveInvoiceEmail(ORDER, "  AP@Lab.EDU ")).toBe("ap@lab.edu");
  });

  it("returns exactly one address \u2014 Stripe bills one customer record", () => {
    const result = resolveInvoiceEmail(ORDER, "ap@lab.edu", "other@lab.edu");
    expect(result).not.toContain(",");
    expect(result).toBe("ap@lab.edu");
  });
});

describe("poCustomFields", () => {
  it("prints the PO when there is one", () => {
    expect(poCustomFields("PO-12345")).toEqual([
      { name: "Purchase order", value: "PO-12345" },
    ]);
  });

  it("is absent when there is no PO, rather than an empty field", () => {
    for (const empty of [null, undefined, "", "   "]) {
      expect(poCustomFields(empty)).toBeUndefined();
    }
  });

  it("truncates to what Stripe will accept instead of being rejected", () => {
    const field = poCustomFields("P".repeat(300))!;
    expect(field[0].value).toHaveLength(MAX_PO_NUMBER_LENGTH);
  });

  it("trims, so a pasted PO does not carry whitespace onto the invoice", () => {
    expect(poCustomFields("  PO-9  ")![0].value).toBe("PO-9");
  });
});


describe("orderAddress", () => {
  const shipping = {
    shippingAddress1: "1011 Oriole Way",
    shippingAddress2: null,
    shippingCity: "San Marcos",
    shippingState: "CA",
    shippingZip: "92078",
    shippingCountry: "US",
  };

  it("gives Stripe an address so tax location can resolve", () => {
    // Without this the customer reads "tax location: unknown" even though
    // checkout collected a full address.
    expect(orderAddress(shipping)).toEqual({
      line1: "1011 Oriole Way",
      line2: undefined,
      city: "San Marcos",
      state: "CA",
      postal_code: "92078",
      country: "US",
    });
  });

  it("prefers the billing address when there is one", () => {
    const result = orderAddress({
      ...shipping,
      billingAddress1: "PO Box 9",
      billingCity: "Carlsbad",
      billingState: "CA",
      billingZip: "92011",
      billingCountry: "US",
    });
    expect(result?.line1).toBe("PO Box 9");
    expect(result?.postal_code).toBe("92011");
  });

  it("does not mix the two addresses together", () => {
    // Taking line1 from billing and city from shipping would produce an
    // address that exists nowhere.
    const result = orderAddress({
      ...shipping,
      billingAddress1: "PO Box 9",
      billingCountry: "US",
    });
    expect(result?.line1).toBe("PO Box 9");
    expect(result?.city).toBeUndefined();
  });

  it("returns nothing when there is no country to locate", () => {
    expect(orderAddress({})).toBeNull();
    expect(orderAddress({ shippingCity: "San Marcos" })).toBeNull();
  });

  it("omits blank fields rather than sending empty strings", () => {
    const result = orderAddress({ ...shipping, shippingState: "   ", shippingCity: "" });
    expect(result?.state).toBeUndefined();
    expect(result?.city).toBeUndefined();
    expect(result?.country).toBe("US");
  });
});

describe("isCaliforniaSale", () => {
  it("is true for a California destination", () => {
    expect(isCaliforniaSale({ country: "US", state: "CA" })).toBe(true);
  });

  it("is false elsewhere in the US — no nexus, not a zero rate", () => {
    expect(isCaliforniaSale({ country: "US", state: "MA" })).toBe(false);
  });

  it("is false for a California-like state abroad", () => {
    expect(isCaliforniaSale({ country: "CA", state: "CA" })).toBe(false);
  });

  it("is false when there is no address to judge", () => {
    expect(isCaliforniaSale(null)).toBe(false);
    expect(isCaliforniaSale({ country: "US" })).toBe(false);
  });
});

describe("CA_SALES_TAX_PERCENT", () => {
  it("is the seller's location rate, not a destination rate", () => {
    // Stripe Tax would source to the buyer's district and charge more. This
    // constant exists so the collected rate is a deliberate, auditable choice.
    expect(CA_SALES_TAX_PERCENT).toBe(7.75);
  });
});
