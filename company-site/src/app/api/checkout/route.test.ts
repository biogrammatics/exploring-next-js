import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ── Mock all external dependencies so the route's pricing/persistence logic
//    can be exercised without a database, Stripe, auth, or the network. ───────
vi.mock("@/lib/db", () => ({
  prisma: {
    vector: { findUnique: vi.fn() },
    pichiaStrain: { findUnique: vi.fn() },
    product: { findUnique: vi.fn() },
    order: { create: vi.fn(), update: vi.fn() },
    user: { findUnique: vi.fn() },
  },
}));
vi.mock("@/lib/stripe", () => ({
  stripe: { checkout: { sessions: { create: vi.fn() } } },
}));
vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("@/lib/shipstation", () => ({ getQuotedRates: vi.fn() }));
vi.mock("@/lib/account-emails", () => ({ isAddressOnAccount: vi.fn() }));
vi.mock("@/lib/invoicing", () => ({
  issueInvoiceForOrder: vi.fn(),
  californiaTaxRate: vi.fn(),
}));
vi.mock("@/lib/invoice-notification", () => ({ notifyInvoiceRequested: vi.fn() }));

import { POST } from "./route";
import { prisma } from "@/lib/db";
import { stripe } from "@/lib/stripe";
import { auth } from "@/lib/auth";
import { getQuotedRates } from "@/lib/shipstation";
import { californiaTaxRate, issueInvoiceForOrder } from "@/lib/invoicing";
import { isAddressOnAccount } from "@/lib/account-emails";
import { CA_SALES_TAX_PERCENT } from "@/lib/sales-tax";
import { notifyInvoiceRequested } from "@/lib/invoice-notification";
import { userSession } from "@/test/session-fixtures";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";

type Body = Record<string, unknown>;

function makeRequest(body: Body) {
  return new Request("http://localhost/api/checkout", {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "content-type": "application/json" },
  }) as unknown as Parameters<typeof POST>[0];
}

const shipping = {
  name: "Ada Lovelace",
  email: "ada@example.com",
  phone: "555-0100",
  address1: "1 Analytical Way",
  address2: "",
  city: "Carlsbad",
  state: "CA",
  zip: "92011",
  country: "US",
};

/** A valid service selection matching the default getQuotedRates mock. */
const groundRate = { serviceCode: "fedex_ground", costCents: 3000 };

type CreatedItems = { create: Array<Record<string, unknown>> };
type OrderData = {
  customerEmail: string;
  billingContactEmail?: string | null;
  status?: string;
  taxAmount?: number;
  subtotal: number;
  total: number;
  shippingCost: number;
  shippingMethod: string | null;
  shippingName?: string;
  shippingAddress1?: string;
  shippingCity?: string;
  shippingState?: string;
  shippingZip?: string;
  shippingCountry?: string;
  userId?: string;
  vectorOrderItems: CreatedItems;
  strainOrderItems: CreatedItems;
  items: CreatedItems;
};

/** The data object passed to prisma.order.create in the most recent call. */
function lastOrderData(): OrderData {
  return vi.mocked(prisma.order.create).mock.calls.at(-1)![0]
    .data as unknown as OrderData;
}

type StripeArgs = {
  customer_email: string;
  success_url: string;
  cancel_url: string;
  line_items: Array<{
    price_data: { unit_amount: number; product_data: { name: string } };
  }>;
  metadata: Record<string, string>;
};

/** The args passed to stripe.checkout.sessions.create in the most recent call. */
function lastStripeArgs(): StripeArgs {
  return vi.mocked(stripe.checkout.sessions.create).mock.calls.at(-1)![0] as unknown as StripeArgs;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(auth).mockResolvedValue(null as never);
  vi.mocked(prisma.order.create).mockResolvedValue({
    id: "order_1",
    orderNumber: "ORD-0001",
  } as never);
  vi.mocked(prisma.user.findUnique).mockResolvedValue({
    invoicingEnabled: false,
    paymentTermsDays: null,
  } as never);
  vi.mocked(issueInvoiceForOrder).mockResolvedValue({
    invoiceId: "in_test_1",
    hostedInvoiceUrl: "https://stripe.test/invoice",
    dueAt: new Date("2027-01-01"),
  } as never);
  vi.mocked(notifyInvoiceRequested).mockResolvedValue({ notified: true } as never);
  vi.mocked(californiaTaxRate).mockResolvedValue("txr_test_ca" as never);
  // Default: the address IS on the account. Tests that care override.
  vi.mocked(isAddressOnAccount).mockResolvedValue(true as never);
  vi.mocked(prisma.order.update).mockResolvedValue({} as never);
  vi.mocked(stripe.checkout.sessions.create).mockResolvedValue({
    id: "cs_test_123",
    url: "https://stripe.test/checkout",
  } as never);

  // Carrier is reachable and quotes one service by default.
  vi.mocked(getQuotedRates).mockResolvedValue([
    {
      serviceName: "FedEx Ground",
      serviceCode: "fedex_ground",
      carrierCode: "fedex",
      shipmentCost: 25,
      otherCost: 0,
      totalCost: 30, // dollars, handling already applied
    },
  ] as never);

  vi.mocked(prisma.vector.findUnique).mockResolvedValue({
    id: "vec_1",
    name: "pJAN",
    description: "Expression vector",
    salePrice: 5000,
    availableForSale: true,
    isPublic: true,
    productStatus: { isAvailable: true },
  } as never);
  vi.mocked(prisma.pichiaStrain.findUnique).mockResolvedValue({
    id: "strain_1",
    name: "Bg11",
    genotype: "his4",
    salePrice: 3000,
    isPublic: true,
    productStatus: { isAvailable: true },
  } as never);
  vi.mocked(prisma.product.findUnique).mockResolvedValue({
    id: "prod_1",
    name: "Competent cells kit",
    description: "Kit",
    price: 2000,
    active: true,
  } as never);
});

describe("checkout: order-item persistence (finding #2)", () => {
  it("persists vector, strain, AND generic-product items for a mixed cart", async () => {
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        items: [
          { productId: "vec_1", productType: "vector", quantity: 1 },
          { productId: "strain_1", productType: "strain", quantity: 1 },
          { productId: "prod_1", productType: "product", quantity: 1 },
        ],
      })
    );

    expect(res.status).toBe(200);
    const data = lastOrderData();
    expect(data.vectorOrderItems.create).toHaveLength(1);
    expect(data.strainOrderItems.create).toHaveLength(1); // was silently dropped before
    expect(data.items.create).toHaveLength(1); // was silently dropped before
    expect(data.subtotal).toBe(5000 + 3000 + 2000);
  });

  it("records strain items with correct quantity and captured price", async () => {
    await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        items: [{ productId: "strain_1", productType: "strain", quantity: 3 }],
      })
    );
    const strainItem = lastOrderData().strainOrderItems.create[0];
    expect(strainItem).toMatchObject({
      strainId: "strain_1",
      quantity: 3,
      price: 3000,
    });
    expect(lastOrderData().subtotal).toBe(9000);
  });
});

describe("checkout: server-side shipping recompute (finding #1)", () => {
  it("charges the server-quoted price and ignores a tampered client costCents", async () => {
    const res = await POST(
      makeRequest({
        shipping,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
        // Attacker claims shipping costs 1 cent:
        shippingRate: { serviceCode: "fedex_ground", costCents: 1 },
      })
    );

    expect(res.status).toBe(200);
    const data = lastOrderData();
    expect(data.shippingCost).toBe(3000); // 30 USD -> 3000 cents, NOT 1
    // The fixture ships to Carlsbad CA, so tax applies — on the goods only,
    // never on the shipping.
    const tax = Math.round(5000 * (CA_SALES_TAX_PERCENT / 100));
    expect(data.taxAmount).toBe(tax);
    expect(data.total).toBe(5000 + 3000 + tax);
    expect(data.shippingMethod).toBe("FedEx Ground");

    // Stripe is also charged the recomputed shipping amount.
    const shipLine = lastStripeArgs().line_items.find((li) =>
      li.price_data.product_data.name.startsWith("Shipping:")
    );
    expect(shipLine?.price_data.unit_amount).toBe(3000);
    expect(lastStripeArgs().metadata.shippingPending).toBe("false");
  });

  it("rejects a shipping service code that the server did not quote", async () => {
    const res = await POST(
      makeRequest({
        shipping,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
        shippingRate: { serviceCode: "fedex_free_please", costCents: 0 },
      })
    );

    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("returns 502 without creating an order if rate lookup fails for a selected service", async () => {
    vi.mocked(getQuotedRates).mockRejectedValueOnce(new Error("ShipStation down"));
    const res = await POST(
      makeRequest({
        shipping,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
        shippingRate: { serviceCode: "fedex_ground", costCents: 1 },
      })
    );

    expect(res.status).toBe(502);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  // Shipping is never client-optional: omitting `shippingRate` used to yield a
  // $0 shipping order. The server now quotes the carrier itself.
  it("rejects a cart with no shipping selection when the carrier quotes rates", async () => {
    const res = await POST(
      makeRequest({
        shipping,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );

    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "Please select a shipping method" });
    expect(getQuotedRates).toHaveBeenCalledTimes(1);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("ignores a client ratesFallback flag when rates are actually available", async () => {
    const res = await POST(
      makeRequest({
        shipping,
        ratesFallback: true,
        shippingRate: null,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("accepts a no-selection cart when the carrier is down, flagging shipping as pending", async () => {
    vi.mocked(getQuotedRates).mockRejectedValueOnce(new Error("ShipStation down"));
    const res = await POST(
      makeRequest({
        shipping,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );

    expect(res.status).toBe(200);
    const data = lastOrderData();
    expect(data.shippingMethod).toBe(SHIPPING_PENDING_QUOTE);
    expect(data.shippingCost).toBe(0);
    const tax = Math.round(5000 * (CA_SALES_TAX_PERCENT / 100));
    expect(data.total).toBe(5000 + tax);
    expect(lastStripeArgs().metadata.shippingPending).toBe("true");
    // No bogus $0 shipping line on the Stripe session.
    expect(
      lastStripeArgs().line_items.some((li) =>
        li.price_data.product_data.name.startsWith("Shipping:")
      )
    ).toBe(false);
  });

  it("requires a destination before quoting", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, zip: "", country: "" },
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(getQuotedRates).not.toHaveBeenCalled();
    expect(prisma.order.create).not.toHaveBeenCalled();
  });
});

describe("checkout: who may order, and on what terms (H63)", () => {
  const vectorItem = [
    { productId: "vec_1", productType: "vector", quantity: 1 },
  ];

  it("refuses an invoice order from a signed-out caller", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        paymentMethod: "invoice",
        items: vectorItem,
      })
    );
    expect(res.status).toBe(401);
    expect((await res.json()).code).toBe("SIGN_IN_REQUIRED");
    expect(prisma.order.create).not.toHaveBeenCalled();
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("refuses it before raising anything at Stripe, even with a billing contact", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        paymentMethod: "invoice",
        billingContactEmail: "ap@victim.example",
        items: vectorItem,
      })
    );
    expect(res.status).toBe(401);
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("allows an invoice order from a signed-in customer", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user_1", email: "ada@example.com", role: "USER", isTeamLogin: false },
      expires: "2999-01-01T00:00:00.000Z",
    } as never);
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        paymentMethod: "invoice",
        items: vectorItem,
      })
    );
    expect(res.status).toBe(200);
    expect(issueInvoiceForOrder).toHaveBeenCalled();
  });

  it("still allows card checkout without a session", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    const res = await POST(
      makeRequest({ shipping, shippingRate: groundRate, items: vectorItem })
    );
    expect(res.status).toBe(200);
  });

  it("establishes an account for every card order, whatever the client asked for", async () => {
    vi.mocked(auth).mockResolvedValue(null as never);
    await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        createAccount: false,
        items: vectorItem,
      })
    );
    expect(lastStripeArgs().metadata.createAccount).toBe("true");
  });
});

describe("checkout: shipping address validation (C62)", () => {
  /**
   * The state field used to be free text. "California" passed validation and
   * then failed the tax rule's `state === "CA"`, so the order was charged no
   * sales tax at all. The server now resolves the region before anything
   * reads it.
   */
  it("normalises a spelled-out state and still charges California tax", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, state: "California" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(200);
    const order = lastOrderData();
    expect(order.shippingState).toBe("CA");
    expect(order.taxAmount).toBeGreaterThan(0);
  });

  it.each(["california", "Calif.", " Ca "])(
    "charges tax for the state spelled %s",
    async (state) => {
      const res = await POST(
        makeRequest({
          shipping: { ...shipping, state },
          shippingRate: groundRate,
          items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
        })
      );
      expect(res.status).toBe(200);
      expect(lastOrderData().taxAmount).toBeGreaterThan(0);
    }
  );

  it("rejects an unrecognised state rather than treating it as out of state", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, state: "Califnoria" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
    const body = await res.json();
    expect(body.error).toBe("Check the shipping address");
    expect(body.details.join(" ")).toMatch(/not a state we recognise/i);
  });

  it("rejects a country we do not ship to", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, country: "Atlantis" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects a malformed US ZIP before quoting the carrier", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, zip: "ABCDE" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(getQuotedRates).not.toHaveBeenCalled();
  });

  it("stores the resolved country code when the name is submitted", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, country: "United States" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(200);
    expect(lastOrderData().shippingCountry).toBe("US");
  });

  it("accepts an international address with a free-text region and no tax", async () => {
    const res = await POST(
      makeRequest({
        shipping: {
          ...shipping,
          city: "Munich",
          state: "Bayern",
          zip: "80331",
          country: "DE",
        },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(200);
    const order = lastOrderData();
    expect(order.shippingCountry).toBe("DE");
    expect(order.shippingState).toBe("Bayern");
    expect(order.taxAmount).toBe(0);
  });

  it("ships to a US territory without charging California tax", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, city: "San Juan", state: "PR", zip: "00901" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(200);
    const order = lastOrderData();
    expect(order.shippingState).toBe("PR");
    expect(order.taxAmount).toBe(0);
  });
});

describe("checkout: product visibility", () => {
  it("rejects a vector that is not public even if it is for sale and priced", async () => {
    vi.mocked(prisma.vector.findUnique).mockResolvedValue({
      id: "vec_hidden",
      name: "pSecret",
      salePrice: 5000,
      availableForSale: true,
      isPublic: false,
      productStatus: { isAvailable: true },
    } as never);
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        items: [{ productId: "vec_hidden", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("rejects a strain whose product status is unavailable", async () => {
    vi.mocked(prisma.pichiaStrain.findUnique).mockResolvedValue({
      id: "strain_1",
      name: "Bg11",
      salePrice: 3000,
      isPublic: true,
      productStatus: { isAvailable: false },
    } as never);
    const res = await POST(
      makeRequest({
        shipping,
        shippingRate: groundRate,
        items: [{ productId: "strain_1", productType: "strain", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });
});

describe("checkout: customer email", () => {
  it("rejects a malformed email", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, email: "not-an-email" },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("normalizes the email before persisting and passing to Stripe", async () => {
    const res = await POST(
      makeRequest({
        shipping: { ...shipping, email: "  Ada@Example.COM " },
        shippingRate: groundRate,
        items: [{ productId: "vec_1", productType: "vector", quantity: 1 }],
      })
    );
    expect(res.status).toBe(200);
    expect(lastOrderData().customerEmail).toBe("ada@example.com");
    expect(lastStripeArgs().customer_email).toBe("ada@example.com");
  });
});

describe("checkout: quantity validation (finding #9)", () => {
  it.each([[0], [-1], [1.5], [1001]])(
    "rejects quantity %s without creating an order",
    async (quantity) => {
      const res = await POST(
        makeRequest({
          shipping,
          shippingRate: groundRate,
          items: [{ productId: "vec_1", productType: "vector", quantity }],
        })
      );
      expect(res.status).toBe(400);
      expect(prisma.order.create).not.toHaveBeenCalled();
    }
  );
});

// ── Pay by invoice ──────────────────────────────────────────────────────────

describe("checkout: pay by invoice", () => {
  const vectorItem = { productId: "v1", productType: "vector", quantity: 1 };

  /**
   * Terms require a signed-in account (AUDIT H63): the goods ship before the
   * money arrives, and a session is the only proof this application has that
   * the customer controls the address. The signed-out case is covered in
   * "who may order, and on what terms".
   */
  beforeEach(() => {
    vi.mocked(auth).mockResolvedValue({
      user: {
        id: "user_1",
        email: "ada@example.com",
        role: "USER",
        isTeamLogin: false,
      },
      expires: "2999-01-01T00:00:00.000Z",
    } as never);
  });

  function invoiceBody(over: Body = {}) {
    return {
      items: [vectorItem],
      shipping,
      shippingRate: groundRate,
      paymentMethod: "invoice",
      ...over,
    };
  }

  /**
   * Supersedes "lets a guest ask to be invoiced". Automating what the team
   * did by hand still stands — there is no credit check and no approval
   * queue — but the customer must be signed in, because terms ship goods
   * before payment and a session is this application's only evidence that
   * the person controls the address (AUDIT H63).
   */
  it("needs no approval, but does need a signed-in account", async () => {
    const res = await POST(makeRequest(invoiceBody()));
    expect(res.status).toBe(200);
    expect(issueInvoiceForOrder).toHaveBeenCalledWith("order_1");

    vi.mocked(auth).mockResolvedValue(null as never);
    const signedOut = await POST(makeRequest(invoiceBody()));
    expect(signedOut.status).toBe(401);
  });

  it("rejects an unrecognised payment method rather than silently charging", async () => {
    const res = await POST(makeRequest(invoiceBody({ paymentMethod: "bitcoin" })));
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("invoices immediately and never opens a Checkout Session", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    const res = await POST(makeRequest(invoiceBody()));
    const body = await res.json();

    expect(body.status).toBe("INVOICED");
    expect(stripe.checkout.sessions.create).not.toHaveBeenCalled();
  });

  it("never consults an account flag \u2014 everyone is invoiced the same way", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(makeRequest(invoiceBody()));
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });

  it("creates the order at INVOICE_REQUESTED, never straight to INVOICED", async () => {
    // INVOICED is only ever reached after Stripe has really sent an invoice,
    // so a failure anywhere leaves a recoverable order.
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(makeRequest(invoiceBody()));
    expect(lastOrderData()).toMatchObject({ status: "INVOICE_REQUESTED" });
  });

  it("keeps the order when Stripe refuses, and flags it for retry", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    vi.mocked(issueInvoiceForOrder).mockRejectedValue(new Error("stripe down"));

    const res = await POST(makeRequest(invoiceBody()));
    const body = await res.json();

    // The customer is told their order was received \u2014 payment was never
    // attempted, so "payment failed" would be a lie.
    expect(res.status).toBe(200);
    expect(body.status).toBe("INVOICE_REQUESTED");
    expect(notifyInvoiceRequested).toHaveBeenCalledWith(
      expect.objectContaining({ failed: true })
    );
  });

  it("records an accounts-payable address the account has verified", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    vi.mocked(isAddressOnAccount).mockResolvedValue(true as never);
    await POST(
      makeRequest(invoiceBody({ billingContactEmail: " AP@Lab.EDU " }))
    );
    expect(lastOrderData()).toMatchObject({
      billingContactEmail: "ap@lab.edu",
    });
  });

  it("refuses to bill an address the account has not proved it controls", async () => {
    // The whole of AUDIT F1: a signed-in buyer could nominate any address and
    // a real finalized Stripe invoice was emailed there.
    vi.mocked(auth).mockResolvedValue(userSession as never);
    vi.mocked(isAddressOnAccount).mockResolvedValue(false as never);

    const res = await POST(
      makeRequest(invoiceBody({ billingContactEmail: "ap@victim.edu" }))
    );

    expect(res.status).toBe(403);
    expect((await res.json()).code).toBe("BILLING_EMAIL_NOT_ON_ACCOUNT");
  });

  it("creates no order at all when the billing address is refused", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    vi.mocked(isAddressOnAccount).mockResolvedValue(false as never);
    await POST(makeRequest(invoiceBody({ billingContactEmail: "ap@victim.edu" })));
    expect(prisma.order.create).not.toHaveBeenCalled();
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("checks ownership against the account, not the typed address", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(makeRequest(invoiceBody({ billingContactEmail: "AP@Lab.EDU" })));
    expect(isAddressOnAccount).toHaveBeenCalledWith(
      userSession.user.id,
      "ap@lab.edu"
    );
  });

  it("does not consult the account when no billing address is given", async () => {
    vi.mocked(auth).mockResolvedValue(userSession as never);
    await POST(makeRequest(invoiceBody()));
    expect(isAddressOnAccount).not.toHaveBeenCalled();
  });

  it("stores no billing address when none is given", async () => {
    await POST(makeRequest(invoiceBody()));
    expect(lastOrderData().billingContactEmail).toBeNull();
    await POST(makeRequest(invoiceBody({ billingContactEmail: "   " })));
    expect(lastOrderData().billingContactEmail).toBeNull();
  });

  it("catches a mistyped billing address at checkout, not in a void", async () => {
    const res = await POST(
      makeRequest(invoiceBody({ billingContactEmail: "not-an-email" }))
    );
    expect(res.status).toBe(400);
    expect(prisma.order.create).not.toHaveBeenCalled();
  });

  it("still prices shipping server-side on the invoice path", async () => {
    await POST(makeRequest(invoiceBody()));
    expect(lastOrderData().shippingCost).toBeGreaterThan(0);
  });
});

describe("checkout: the card path is unchanged", () => {
  const cardBody = {
    items: [{ productId: "v1", productType: "vector", quantity: 1 }],
    shipping,
    shippingRate: groundRate,
  };

  it("defaults to card when no payment method is sent", async () => {
    const res = await POST(makeRequest(cardBody));
    expect(res.status).toBe(200);
    expect(stripe.checkout.sessions.create).toHaveBeenCalled();
    expect(issueInvoiceForOrder).not.toHaveBeenCalled();
  });

  it("creates a card order at PENDING", async () => {
    await POST(makeRequest(cardBody));
    expect(lastOrderData()).toMatchObject({ status: "PENDING" });
  });

  it("accepts an explicit card choice identically", async () => {
    await POST(makeRequest({ ...cardBody, paymentMethod: "card" }));
    expect(stripe.checkout.sessions.create).toHaveBeenCalled();
    expect(prisma.user.findUnique).not.toHaveBeenCalled();
  });
});

describe("checkout: sales tax on the card path", () => {
  const item = { productId: "vec_1", productType: "vector", quantity: 1 };

  it("taxes a California order at the seller's rate", async () => {
    await POST(makeRequest({ shipping, items: [item], shippingRate: groundRate }));
    expect(lastOrderData().taxAmount).toBe(
      Math.round(5000 * (CA_SALES_TAX_PERCENT / 100))
    );
  });

  it("does not tax an out-of-state order", async () => {
    await POST(
      makeRequest({
        shipping: { ...shipping, state: "MA", city: "Cambridge", zip: "02139" },
        items: [item],
        shippingRate: groundRate,
      })
    );
    expect(lastOrderData().taxAmount).toBe(0);
    expect(californiaTaxRate).not.toHaveBeenCalled();
  });

  it("puts the rate on the goods and never on the shipping line", async () => {
    // California does not tax separately stated delivery.
    await POST(makeRequest({ shipping, items: [item], shippingRate: groundRate }));
    const lines = lastStripeArgs().line_items as Array<{
      price_data: { product_data: { name: string } };
      tax_rates?: string[];
    }>;
    const goods = lines.filter(
      (l) => !l.price_data.product_data.name.startsWith("Shipping:")
    );
    const ship = lines.filter((l) =>
      l.price_data.product_data.name.startsWith("Shipping:")
    );
    expect(goods.every((l) => l.tax_rates?.includes("txr_test_ca"))).toBe(true);
    expect(ship.every((l) => l.tax_rates === undefined)).toBe(true);
  });

  it("asks Stripe for no automatic tax, which would source to the buyer", async () => {
    await POST(makeRequest({ shipping, items: [item], shippingRate: groundRate }));
    expect(lastStripeArgs()).not.toHaveProperty("automatic_tax");
  });

  it("includes tax in the order total", async () => {
    await POST(makeRequest({ shipping, items: [item], shippingRate: groundRate }));
    const d = lastOrderData();
    expect(d.total).toBe(d.subtotal + d.shippingCost + (d.taxAmount ?? 0));
  });
});

describe("checkout: Stripe return URLs follow SITE_URL", () => {
  /**
   * These pin the shape of both URLs and the H10 regression (no literal
   * "undefined" origin).
   *
   * What they do NOT prove is the reason the code changed. Checkout used to
   * build these from NEXT_PUBLIC_BASE_URL, which Next inlines at build time
   * even in server code, so in production the origin was frozen into the
   * compiled handler and no restart could move it. Vitest does no such
   * inlining — it reads process.env at call time either way — so the
   * "picks up a changed origin" case below would have passed against the old
   * code too. The evidence for the actual bug is in the build output, not
   * here: grep .next/server after `npm run build` and the handler contains
   *
   *   success_url:"<origin>/checkout/success?session_id=..."
   *
   * as a literal. A test cannot reach that; only a build can. Noted so nobody
   * reads a green suite as proof the inlining problem is gone.
   */
  const item = { productId: "vec_1", productType: "vector", quantity: 1 };
  const body = { shipping, items: [item], shippingRate: groundRate };
  const original = process.env.SITE_URL;

  afterEach(() => {
    if (original === undefined) delete process.env.SITE_URL;
    else process.env.SITE_URL = original;
  });

  it("sends Stripe back to the configured origin", async () => {
    process.env.SITE_URL = "https://www.biogrammatics.com";
    await POST(makeRequest(body));
    const args = lastStripeArgs();
    expect(args.success_url).toBe(
      "https://www.biogrammatics.com/checkout/success?session_id={CHECKOUT_SESSION_ID}"
    );
    expect(args.cancel_url).toBe("https://www.biogrammatics.com/checkout/cancelled");
  });

  it("picks up a changed origin without a rebuild", async () => {
    process.env.SITE_URL = "https://beta.biogrammatics.com";
    await POST(makeRequest(body));
    expect(lastStripeArgs().cancel_url).toBe(
      "https://beta.biogrammatics.com/checkout/cancelled"
    );

    process.env.SITE_URL = "https://www.biogrammatics.com";
    await POST(makeRequest(body));
    expect(lastStripeArgs().cancel_url).toBe(
      "https://www.biogrammatics.com/checkout/cancelled"
    );
  });

  it("keeps the Stripe session_id placeholder intact", async () => {
    process.env.SITE_URL = "https://www.biogrammatics.com";
    await POST(makeRequest(body));
    // Stripe substitutes this server-side; encoding the braces would break it.
    expect(lastStripeArgs().success_url).toContain("{CHECKOUT_SESSION_ID}");
  });

  it("never emits the literal 'undefined' as an origin", async () => {
    delete process.env.SITE_URL;
    await POST(makeRequest(body));
    const args = lastStripeArgs();
    // The original H10 bug: an unset variable produced
    // "undefined/checkout/success?...", which Stripe rejects outright.
    expect(args.success_url).not.toContain("undefined");
    expect(args.success_url.startsWith("https://")).toBe(true);
  });
});
