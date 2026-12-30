import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/db", () => ({
  prisma: {
    order: { findUnique: vi.fn(), updateMany: vi.fn() },
    user: { update: vi.fn() },
  },
}));
vi.mock("@/lib/stripe", () => ({ getStripe: vi.fn() }));

import { issueInvoiceForOrder } from "./invoicing";
import { prisma } from "@/lib/db";
import { getStripe } from "@/lib/stripe";

/** A Stripe double recording every call, so ordering can be asserted. */
function makeStripe(over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const invoice = {
    id: "in_new",
    status: "draft",
    lines: { data: [] },
    due_date: 1800000000,
    total: 15469,
    total_taxes: [{ amount: 969 }],
    hosted_invoice_url: "https://stripe.test/i/in_new",
  };
  const stripe = {
    calls,
    customers: {
      list: vi.fn(async () => {
        calls.push("customers.list");
        return { data: [] };
      }),
      create: vi.fn(async () => {
        calls.push("customers.create");
        return { id: "cus_1" };
      }),
      retrieve: vi.fn(async () => {
        calls.push("customers.retrieve");
        return { id: "cus_1", deleted: false, address: {}, email: "buyer@lab.edu" };
      }),
      update: vi.fn(async () => {
        calls.push("customers.update");
        return { id: "cus_1" };
      }),
    },
    invoices: {
      create: vi.fn(async () => {
        calls.push("invoices.create");
        return invoice;
      }),
      retrieve: vi.fn(async () => {
        calls.push("invoices.retrieve");
        return invoice;
      }),
      finalizeInvoice: vi.fn(async () => {
        calls.push("invoices.finalize");
        return invoice;
      }),
      sendInvoice: vi.fn(async () => {
        calls.push("invoices.send");
        return invoice;
      }),
      voidInvoice: vi.fn(async () => {
        calls.push("invoices.void");
        return invoice;
      }),
    },
    invoiceItems: {
      create: vi.fn(async () => {
        calls.push("invoiceItems.create");
        return {};
      }),
    },
    taxRates: {
      list: vi.fn(async () => ({ data: [] })),
      create: vi.fn(async () => ({ id: "txr_1" })),
    },
    ...over,
  };
  return stripe;
}

function order(over: Record<string, unknown> = {}) {
  return {
    id: "o1",
    orderNumber: "ORD-1",
    status: "INVOICE_REQUESTED",
    customerEmail: "buyer@lab.edu",
    billingContactEmail: null,
    stripeInvoiceId: null,
    stripeCustomerId: "cus_1",
    userId: null,
    user: null,
    subtotal: 12500,
    shippingCost: 2000,
    taxAmount: 0,
    total: 14500,
    shippingMethod: "FedEx Ground®",
    shippingCountry: "US",
    shippingState: "MA",
    billingName: null,
    shippingName: "Ada",
    poNumber: null,
    items: [],
    vectorOrderItems: [
      { id: "v", quantity: 1, price: 12500, vectorId: "v1", vector: { name: "pJAG" } },
    ],
    strainOrderItems: [],
    ...over,
  };
}

let stripe: ReturnType<typeof makeStripe>;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
  stripe = makeStripe();
  vi.mocked(getStripe).mockReturnValue(stripe as never);
  vi.mocked(prisma.order.findUnique).mockResolvedValue(order() as never);
  vi.mocked(prisma.order.updateMany).mockResolvedValue({ count: 1 } as never);
});

describe("issueInvoiceForOrder — the invoice id is recorded before it can be lost (F4)", () => {
  it("persists the invoice id BEFORE finalizing or sending", async () => {
    await issueInvoiceForOrder("o1");

    const writeIndex = vi
      .mocked(prisma.order.updateMany)
      .mock.calls.findIndex(
        (c) => (c[0] as { data: Record<string, unknown> }).data.stripeInvoiceId === "in_new"
      );
    expect(writeIndex).toBeGreaterThanOrEqual(0);

    // Everything after creation can fail on a request Stripe already
    // processed; an invoice the database cannot name is unvoidable.
    expect(stripe.calls.indexOf("invoices.create")).toBeLessThan(
      stripe.calls.indexOf("invoices.finalize")
    );
    expect(stripe.calls.indexOf("invoices.finalize")).toBeLessThan(
      stripe.calls.indexOf("invoices.send")
    );
  });

  it("guards that early write so it cannot clobber another attempt", async () => {
    await issueInvoiceForOrder("o1");
    const early = vi
      .mocked(prisma.order.updateMany)
      .mock.calls.map((c) => c[0] as { where: Record<string, unknown> })
      .find((a) => a.where.stripeInvoiceId === null);
    expect(early?.where).toMatchObject({
      id: "o1",
      status: "INVOICE_REQUESTED",
      stripeInvoiceId: null,
    });
  });
});

describe("issueInvoiceForOrder — a stranded draft is resumed, not re-billed (F4)", () => {
  it("resumes an existing DRAFT instead of creating a second invoice", async () => {
    // This is the double-billing case: send failed on a request Stripe had
    // processed, so a draft exists and the retry must finish it.
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({ stripeInvoiceId: "in_stranded" }) as never
    );
    await issueInvoiceForOrder("o1");

    expect(stripe.invoices.retrieve).toHaveBeenCalledWith("in_stranded");
    expect(stripe.invoices.create).not.toHaveBeenCalled();
    expect(stripe.calls).toContain("invoices.send");
  });

  it("does not re-add line items to a draft that already has them", async () => {
    stripe.invoices.retrieve = vi.fn(async () => ({
      id: "in_stranded",
      status: "draft",
      lines: { data: [{ id: "il_1" }] },
      due_date: 1800000000,
      total: 15469,
    })) as never;
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({ stripeInvoiceId: "in_stranded" }) as never
    );

    await issueInvoiceForOrder("o1");
    expect(stripe.invoiceItems.create).not.toHaveBeenCalled();
  });

  it("refuses an invoice that was already sent, rather than billing twice", async () => {
    stripe.invoices.retrieve = vi.fn(async () => ({
      id: "in_open",
      status: "open",
      lines: { data: [] },
    })) as never;
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({ stripeInvoiceId: "in_open" }) as never
    );

    await expect(issueInvoiceForOrder("o1")).rejects.toThrow(/already been billed/i);
    expect(stripe.invoices.create).not.toHaveBeenCalled();
    expect(stripe.invoices.sendInvoice).not.toHaveBeenCalled();
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled();
  });

  it("refuses a paid invoice too", async () => {
    stripe.invoices.retrieve = vi.fn(async () => ({
      id: "in_paid",
      status: "paid",
      lines: { data: [] },
    })) as never;
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({ stripeInvoiceId: "in_paid" }) as never
    );
    await expect(issueInvoiceForOrder("o1")).rejects.toThrow(/paid/i);
  });
});

describe("issueInvoiceForOrder — identity is separated from delivery (F1/F3)", () => {
  it("searches for the customer by the ACCOUNT address, never the billing one", async () => {
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({
        stripeCustomerId: null,
        billingContactEmail: "ap@lab.edu",
      }) as never
    );
    await issueInvoiceForOrder("o1");

    // Searching by the billing address is how an unrelated party's Stripe
    // customer got cross-linked onto the buyer's account.
    expect(stripe.customers.list).toHaveBeenCalledWith(
      expect.objectContaining({ email: "buyer@lab.edu" })
    );
  });

  it("writes the billing address onto the customer, or delivery has no effect", async () => {
    // Stripe sends an invoice to the customer's email. This was computed and
    // then never applied, so a repeat buyer's bill went to their first order's
    // address while the order row said accounts payable.
    vi.mocked(prisma.order.findUnique).mockResolvedValue(
      order({ billingContactEmail: "ap@lab.edu" }) as never
    );
    await issueInvoiceForOrder("o1");

    expect(stripe.customers.update).toHaveBeenCalledWith(
      "cus_1",
      expect.objectContaining({ email: "ap@lab.edu" })
    );
  });

  it("leaves the customer alone when the address already matches", async () => {
    await issueInvoiceForOrder("o1");
    expect(stripe.customers.update).not.toHaveBeenCalled();
  });
});
