import { describe, it, expect } from "vitest";
import {
  formatAddress,
  orderConfirmationEmail,
  paymentSummary,
  shippingUnpriced,
  type OrderConfirmationInput,
} from "./order-notification";
import { SHIPPING_PENDING_QUOTE } from "./order-status";

function order(over: Partial<OrderConfirmationInput> = {}): OrderConfirmationInput {
  return {
    orderNumber: "ORD-0042",
    status: "PAID",
    lines: [
      {
        id: "l1",
        kind: "vector",
        refId: "v1",
        name: "pJAG v2",
        quantity: 1,
        unitPrice: 50000,
        lineTotal: 50000,
      },
    ],
    subtotal: 50000,
    shippingCost: 2000,
    taxAmount: 0,
    total: 52000,
    shippingMethod: "FedEx Ground®",
    shippingName: "Ada Lovelace",
    shippingAddress1: "1 Analytical Way",
    shippingAddress2: null,
    shippingCity: "Carlsbad",
    shippingState: "CA",
    shippingZip: "92011",
    shippingCountry: "United States",
    paymentTermsDays: null,
    invoiceDueAt: null,
    poNumber: null,
    ...over,
  };
}

describe("formatAddress", () => {
  it("builds a conventional address block", () => {
    expect(formatAddress(order())).toEqual([
      "Ada Lovelace",
      "1 Analytical Way",
      "Carlsbad, CA 92011",
      "United States",
    ]);
  });

  it("omits lines the customer did not give, leaving no blank rows", () => {
    const lines = formatAddress(
      order({ shippingAddress2: null, shippingName: null, shippingState: null })
    );
    expect(lines).not.toContain("");
    expect(lines).toEqual(["1 Analytical Way", "Carlsbad 92011", "United States"]);
  });

  it("includes a second address line when there is one", () => {
    expect(formatAddress(order({ shippingAddress2: "Suite 4" }))).toContain(
      "Suite 4"
    );
  });
});

describe("paymentSummary", () => {
  it("tells a card customer nothing further is due", () => {
    const text = paymentSummary(order({ status: "PAID" }));
    expect(text).toMatch(/payment received/i);
    expect(text).not.toMatch(/invoice/i);
  });

  it("tells an invoiced customer that nothing has been charged", () => {
    // The most common misreading of an invoice confirmation is that a card
    // was taken, and the second is that the order is waiting on payment.
    const text = paymentSummary(
      order({ status: "INVOICED", paymentTermsDays: 30, total: 52000 })
    );
    expect(text).toMatch(/nothing has been charged/i);
    expect(text).toMatch(/Net 30/);
    expect(text).toMatch(/\$520\.00/);
    expect(text).toMatch(/started on your order/i);
  });

  it("names the due date when there is one", () => {
    const text = paymentSummary(
      order({
        status: "INVOICED",
        paymentTermsDays: 30,
        invoiceDueAt: new Date("2026-12-31T00:00:00Z"),
      })
    );
    expect(text).toMatch(/December 3[01], 2026/);
  });

  it("does not invent terms it was not given", () => {
    const text = paymentSummary(order({ status: "INVOICED" }));
    expect(text).not.toMatch(/Net \d/);
    expect(text).toMatch(/terms shown on the invoice/i);
  });
});

describe("shippingUnpriced", () => {
  it("is true only when shipping was never quoted", () => {
    expect(
      shippingUnpriced(order({ shippingCost: 0, shippingMethod: SHIPPING_PENDING_QUOTE }))
    ).toBe(true);
  });

  it("is false for genuinely free shipping", () => {
    expect(
      shippingUnpriced(order({ shippingCost: 0, shippingMethod: "FedEx Ground®" }))
    ).toBe(false);
  });

  it("is false whenever shipping was charged", () => {
    expect(shippingUnpriced(order({ shippingCost: 2000 }))).toBe(false);
  });
});

describe("orderConfirmationEmail", () => {
  it("puts the order number in the subject, where a customer searches", () => {
    expect(orderConfirmationEmail(order()).subject).toContain("ORD-0042");
  });

  it("lists what was bought, with quantities and totals", () => {
    const { text } = orderConfirmationEmail(
      order({
        lines: [
          { id: "a", kind: "vector", refId: "v", name: "pJAG v2", quantity: 2, unitPrice: 50000, lineTotal: 100000 },
          { id: "b", kind: "strain", refId: "s", name: "BG10", quantity: 1, unitPrice: 40000, lineTotal: 40000 },
        ],
        subtotal: 140000,
        total: 142000,
      })
    );
    expect(text).toContain("2 x pJAG v2");
    expect(text).toContain("$1,000.00");
    expect(text).toContain("BG10");
    expect(text).toContain("$1,420.00");
  });

  it("shows the shipping service that was charged for", () => {
    const { text } = orderConfirmationEmail(order());
    expect(text).toMatch(/Shipping \(FedEx Ground®\): \$20\.00/);
  });

  it("never tells a customer shipping was free when it was not priced", () => {
    // The order owes shipping that could not be quoted; "$0.00" would be a
    // promise we cannot keep.
    const input = order({ shippingCost: 0, shippingMethod: SHIPPING_PENDING_QUOTE });
    const { text, html } = orderConfirmationEmail(input);
    expect(text).toMatch(/to be quoted/i);
    expect(text).not.toMatch(/Shipping.*\$0\.00/);
    expect(html).not.toContain(SHIPPING_PENDING_QUOTE);
  });

  it("prints a purchase order number when the order carries one", () => {
    const { text, html } = orderConfirmationEmail(order({ poNumber: "PO-991" }));
    expect(text).toContain("PO-991");
    expect(html).toContain("PO-991");
  });

  it("omits the purchase order line entirely when there is none", () => {
    const { text } = orderConfirmationEmail(order({ poNumber: null }));
    expect(text).not.toMatch(/purchase order/i);
  });

  it("ships a text part as well as html, for clients that refuse html", () => {
    const { text, html } = orderConfirmationEmail(order());
    expect(text.length).toBeGreaterThan(50);
    expect(text).not.toContain("<");
    expect(html).toContain("<div");
  });

  it("tells the customer how to ask about the order", () => {
    expect(orderConfirmationEmail(order()).text).toMatch(/reply/i);
  });
});

describe("order confirmation: customer text cannot inject markup (H64)", () => {
  const hostile = {
    orderNumber: "BG-1042",
    status: "PAID" as const,
    lines: [{ quantity: 1, name: '<img src=x onerror="alert(1)">', lineTotal: 10000 }],
    subtotal: 10000,
    shippingCost: 0,
    taxAmount: 775,
    total: 10775,
    shippingMethod: '<script>evil()</script>',
    shippingName: '<a href="https://evil.test">Pay your overdue balance here</a>',
    shippingAddress1: "1 Lab Way",
    shippingAddress2: null,
    shippingCity: "Carlsbad",
    shippingState: "CA",
    shippingZip: "92008",
    shippingCountry: "US",
    paymentTermsDays: null,
    invoiceDueAt: null,
    poNumber: "<script>alert(1)</script>",
  };

  it("escapes a hostile shipping name instead of rendering a link", () => {
    const { html } = orderConfirmationEmail(hostile as never);
    expect(html).not.toContain("<a href=");
    expect(html).toContain("&lt;a href=&quot;https://evil.test&quot;&gt;");
  });

  it("escapes a hostile PO number, product name and shipping method", () => {
    const { html } = orderConfirmationEmail(hostile as never);
    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;");
  });

  it("leaves the markup the template itself generates intact", () => {
    const { html } = orderConfirmationEmail(hostile as never);
    expect(html).toContain("<table");
    expect(html).toContain("<strong>BG-1042</strong>");
  });

  it("does not escape the plain-text part, which is not markup", () => {
    const { text } = orderConfirmationEmail(hostile as never);
    expect(text).toContain("<script>alert(1)</script>");
  });
});
