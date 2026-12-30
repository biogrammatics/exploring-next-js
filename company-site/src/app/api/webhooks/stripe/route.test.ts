import { describe, it, expect, vi, beforeEach } from "vitest";

// A single fake transaction client whose methods we can inspect. Declared via
// vi.hoisted so the vi.mock factory (hoisted above imports) can reference it.
const { tx } = vi.hoisted(() => ({
  tx: {
    processedWebhookEvent: { create: vi.fn() },
    order: { updateMany: vi.fn(), findUnique: vi.fn() },
    user: { upsert: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    $transaction: vi.fn(async (cb: (t: typeof tx) => unknown) => cb(tx)),
  },
}));
vi.mock("@/lib/order-notification", () => ({
  sendOrderConfirmation: vi.fn(),
}));
vi.mock("@/lib/stripe", () => ({
  stripe: { webhooks: { constructEvent: vi.fn() } },
}));

import { POST } from "./route";
import { stripe } from "@/lib/stripe";
import { sendOrderConfirmation } from "@/lib/order-notification";
import { Prisma } from "@/generated/prisma/client";

function makeRequest(signature: string | null = "sig_test") {
  return new Request("http://localhost/api/webhooks/stripe", {
    method: "POST",
    body: "{}",
    headers: signature ? { "stripe-signature": signature } : {},
  }) as unknown as Parameters<typeof POST>[0];
}

/** Make stripe.webhooks.constructEvent return a given event object. */
function stubEvent(event: Record<string, unknown>) {
  vi.mocked(stripe.webhooks.constructEvent).mockReturnValue(event as never);
}

function lastUpdateManyArg() {
  return vi.mocked(tx.order.updateMany).mock.calls.at(-1)![0] as {
    where: Record<string, unknown>;
    data: Record<string, unknown>;
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  tx.processedWebhookEvent.create.mockResolvedValue({} as never);
  tx.order.updateMany.mockResolvedValue({ count: 1 } as never);
  tx.order.findUnique.mockResolvedValue({ shippingName: "Ada" } as never);
  tx.user.upsert.mockResolvedValue({ id: "user_new" } as never);
  tx.user.findUnique.mockResolvedValue({ id: "user_1" } as never);
});

describe("stripe webhook: signature", () => {
  it("rejects a request with no signature header", async () => {
    const res = await POST(makeRequest(null));
    expect(res.status).toBe(400);
    expect(stripe.webhooks.constructEvent).not.toHaveBeenCalled();
  });

  it("rejects an invalid signature", async () => {
    vi.mocked(stripe.webhooks.constructEvent).mockImplementation(() => {
      throw new Error("bad sig");
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(400);
    expect(tx.processedWebhookEvent.create).not.toHaveBeenCalled();
  });
});

describe("stripe webhook: idempotency", () => {
  it("acknowledges a replayed event without reprocessing", async () => {
    stubEvent({
      id: "evt_dup",
      type: "checkout.session.completed",
      data: { object: { payment_status: "paid", metadata: { orderId: "o1" } } },
    });
    tx.processedWebhookEvent.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("dup", {
        code: "P2002",
        clientVersion: "7.2.0",
        meta: { modelName: "ProcessedWebhookEvent", target: ["id"] },
      })
    );

    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ duplicate: true });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("does not mistake a uniqueness failure elsewhere for a replayed event", async () => {
    stubEvent({
      id: "evt_user_clash",
      type: "checkout.session.completed",
      data: { object: { payment_status: "paid", metadata: { orderId: "o1" } } },
    });
    // e.g. User.email collided during account creation inside the transaction
    tx.processedWebhookEvent.create.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("email taken", {
        code: "P2002",
        clientVersion: "7.2.0",
        meta: { modelName: "User", target: ["email"] },
      })
    );

    const res = await POST(makeRequest());
    expect(res.status).toBe(500);
  });

  it("records the event id in the same transaction as its side effects", async () => {
    stubEvent({
      id: "evt_1",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "paid",
          payment_intent: "pi_1",
          customer_details: { email: "a@b.com" },
          metadata: { orderId: "o1", createAccount: "false" },
        },
      },
    });
    await POST(makeRequest());
    expect(tx.processedWebhookEvent.create).toHaveBeenCalledWith({
      data: { id: "evt_1", type: "checkout.session.completed" },
    });
  });

  it("returns 500 so Stripe retries when a handler throws", async () => {
    stubEvent({
      id: "evt_err",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "paid",
          customer_details: { email: "a@b.com" },
          metadata: { orderId: "o1", createAccount: "false" },
        },
      },
    });
    tx.order.updateMany.mockRejectedValueOnce(new Error("db down"));
    const res = await POST(makeRequest());
    expect(res.status).toBe(500);
  });
});

describe("stripe webhook: payment gating", () => {
  it("marks a PENDING order PAID only when payment_status is paid", async () => {
    stubEvent({
      id: "evt_paid",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "paid",
          payment_intent: "pi_1",
          customer_details: { email: "a@b.com" },
          metadata: { orderId: "o1", createAccount: "false" },
        },
      },
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);

    const arg = lastUpdateManyArg();
    expect(arg.where).toMatchObject({ id: "o1", status: "PENDING" });
    expect(arg.data).toMatchObject({
      status: "PAID",
      userId: "user_1",
      stripePaymentIntentId: "pi_1",
    });
  });

  it("does NOT fulfill an unpaid completed session", async () => {
    stubEvent({
      id: "evt_unpaid",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "unpaid",
          metadata: { orderId: "o1" },
        },
      },
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(tx.order.updateMany).not.toHaveBeenCalled(); // no fulfillment
    expect(tx.processedWebhookEvent.create).toHaveBeenCalled(); // still recorded
  });

  it("upserts the user when createAccount is true", async () => {
    stubEvent({
      id: "evt_acct",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "paid",
          customer_details: { email: "new@b.com" },
          metadata: { orderId: "o1", createAccount: "true" },
        },
      },
    });
    await POST(makeRequest());
    expect(tx.user.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { email: "new@b.com" } })
    );
    expect(lastUpdateManyArg().data).toMatchObject({ userId: "user_new" });
  });

  it("normalizes the customer email before looking up or creating the user", async () => {
    stubEvent({
      id: "evt_case",
      type: "checkout.session.completed",
      data: {
        object: {
          payment_status: "paid",
          customer_details: { email: "  Mixed.Case@Example.COM " },
          metadata: { orderId: "o1", createAccount: "true" },
        },
      },
    });
    await POST(makeRequest());
    expect(tx.user.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { email: "mixed.case@example.com" },
        create: expect.objectContaining({ email: "mixed.case@example.com" }),
      })
    );
    expect(lastUpdateManyArg().data).toMatchObject({
      customerEmail: "mixed.case@example.com",
    });
  });

  it("fulfills a delayed async_payment_succeeded the same way", async () => {
    stubEvent({
      id: "evt_async_ok",
      type: "checkout.session.async_payment_succeeded",
      data: {
        object: {
          payment_status: "paid",
          metadata: { orderId: "o1", createAccount: "false" },
        },
      },
    });
    await POST(makeRequest());
    expect(lastUpdateManyArg().data).toMatchObject({ status: "PAID" });
  });
});

describe("stripe webhook: lifecycle transitions", () => {
  it("cancels a pending order on session expiry", async () => {
    stubEvent({
      id: "evt_exp",
      type: "checkout.session.expired",
      data: { object: { metadata: { orderId: "o1" } } },
    });
    await POST(makeRequest());
    const arg = lastUpdateManyArg();
    expect(arg.where).toMatchObject({ id: "o1", status: "PENDING" });
    expect(arg.data).toMatchObject({ status: "CANCELLED" });
  });

  it("marks PAYMENT_FAILED on async payment failure", async () => {
    stubEvent({
      id: "evt_async_fail",
      type: "checkout.session.async_payment_failed",
      data: { object: { metadata: { orderId: "o1" } } },
    });
    await POST(makeRequest());
    expect(lastUpdateManyArg().data).toMatchObject({ status: "PAYMENT_FAILED" });
  });

  it("marks REFUNDED on a full charge refund, keyed by payment intent", async () => {
    stubEvent({
      id: "evt_refund",
      type: "charge.refunded",
      data: {
        object: { payment_intent: "pi_1", amount: 5000, amount_refunded: 5000 },
      },
    });
    await POST(makeRequest());
    const arg = lastUpdateManyArg();
    expect(arg.where).toMatchObject({ stripePaymentIntentId: "pi_1" });
    expect(arg.data).toMatchObject({ status: "REFUNDED" });
  });

  it("leaves status unchanged on a partial refund", async () => {
    stubEvent({
      id: "evt_partial",
      type: "charge.refunded",
      data: {
        object: { payment_intent: "pi_1", amount: 5000, amount_refunded: 2000 },
      },
    });
    await POST(makeRequest());
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("marks DISPUTED when a dispute is created", async () => {
    stubEvent({
      id: "evt_dispute",
      type: "charge.dispute.created",
      data: { object: { payment_intent: "pi_1" } },
    });
    await POST(makeRequest());
    const arg = lastUpdateManyArg();
    expect(arg.where).toMatchObject({ stripePaymentIntentId: "pi_1" });
    expect(arg.data).toMatchObject({ status: "DISPUTED" });
  });
});

describe("stripe webhook: invoice events", () => {
  const invoiceEvent = (type: string, invoice: Record<string, unknown>) => ({
    id: `evt_${type}_${Math.random().toString(36).slice(2)}`,
    type,
    data: { object: { id: "in_123", ...invoice } },
  });

  /**
   * AUDIT H65. Terms orders are meant to ship before they are paid, so the
   * old single update gated on status IN (INVOICED, PAYMENT_FAILED) matched
   * nothing once an admin had moved the order on — and the event was still
   * written to the ledger, so it could never be retried. The payment is now
   * recorded against the invoice alone, and the lifecycle advances
   * separately.
   */
  it("records payment against the invoice regardless of where fulfilment has got to", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());

    const calls = vi.mocked(tx.order.updateMany).mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    );
    const payment = calls.find((c) => "paidAt" in c.data);
    expect(payment).toBeDefined();
    // No status in the guard: a SHIPPED order is matched too.
    expect(payment!.where).toEqual({ stripeInvoiceId: "in_123", paidAt: null });
    expect(payment!.data.paidAt).toBeInstanceOf(Date);
  });

  it("does not walk fulfilment backwards when a shipped order is paid", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());

    const calls = vi.mocked(tx.order.updateMany).mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    );
    const advance = calls.find((c) => c.data.status === "PAID");
    // Only an order still awaiting payment is moved to PAID; SHIPPED stays
    // SHIPPED and is now shipped AND paid, which paidAt records.
    expect(advance!.where.status).toEqual({ in: ["INVOICED", "PAYMENT_FAILED"] });
  });

  it("only records the payment once, so a replay cannot restamp paidAt", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());
    const calls = vi.mocked(tx.order.updateMany).mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown> }
    );
    expect(calls.find((c) => "paidAt" in c.where)!.where.paidAt).toBeNull();
  });

  it("marks an unpaid invoice that was voided or written off", async () => {
    stubEvent(invoiceEvent("invoice.marked_uncollectible", {}));
    await POST(makeRequest());
    const calls = vi.mocked(tx.order.updateMany).mock.calls.map(
      (c) => c[0] as { where: Record<string, unknown>; data: Record<string, unknown> }
    );
    const writeOff = calls.find((c) => "writtenOffAt" in c.data);
    expect(writeOff).toBeDefined();
    expect(writeOff!.where).toEqual({
      stripeInvoiceId: "in_123",
      paidAt: null,
      writtenOffAt: null,
    });
  });

  it("settles an invoiced order on invoice.paid", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);

    const { where, data } = lastUpdateManyArg();
    expect(where.stripeInvoiceId).toBe("in_123");
    expect(data).toEqual({ status: "PAID" });
  });

  it("lets a customer who pays after a bounced attempt still reach PAID", async () => {
    // A failed charge against an invoice is recoverable, not terminal.
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());
    expect(lastUpdateManyArg().where.status).toEqual({
      in: ["INVOICED", "PAYMENT_FAILED"],
    });
  });

  it("does not re-stamp orderedAt — an invoiced order was committed when sent", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());
    expect(lastUpdateManyArg().data).not.toHaveProperty("orderedAt");
  });

  it("marks a failed invoice payment without cancelling the order", async () => {
    stubEvent(invoiceEvent("invoice.payment_failed", {}));
    await POST(makeRequest());

    const { where, data } = lastUpdateManyArg();
    // paidAt: null is part of the guard now — a bounced attempt must not pull
    // an order that has already been paid backwards (AUDIT H65).
    expect(where).toEqual({
      stripeInvoiceId: "in_123",
      status: "INVOICED",
      paidAt: null,
    });
    expect(data).toEqual({ status: "PAYMENT_FAILED" });
  });

  it("backfills the due date on invoice.finalized, only when absent", async () => {
    stubEvent(
      invoiceEvent("invoice.finalized", { due_date: 1800000000 })
    );
    await POST(makeRequest());

    const { where, data } = lastUpdateManyArg();
    // The null guard is what stops a replay overwriting a date we already hold.
    expect(where).toEqual({ stripeInvoiceId: "in_123", invoiceDueAt: null });
    expect(data.invoiceDueAt).toEqual(new Date(1800000000 * 1000));
  });

  it("ignores a finalize with no due date rather than writing null", async () => {
    stubEvent(invoiceEvent("invoice.finalized", { due_date: null }));
    await POST(makeRequest());
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("cancels the order when an invoice is voided", async () => {
    stubEvent(invoiceEvent("invoice.voided", {}));
    await POST(makeRequest());
    expect(lastUpdateManyArg().data).toEqual({ status: "CANCELLED" });
  });

  it("cancels the order when an invoice is written off", async () => {
    stubEvent(invoiceEvent("invoice.marked_uncollectible", {}));
    await POST(makeRequest());
    expect(lastUpdateManyArg().data).toEqual({ status: "CANCELLED" });
  });

  it("never cancels a PAID order on a void — that is a refund, not a write-off", async () => {
    stubEvent(invoiceEvent("invoice.voided", {}));
    await POST(makeRequest());
    const statuses = lastUpdateManyArg().where.status as { in: string[] };
    expect(statuses.in).not.toContain("PAID");
    expect(statuses.in).toEqual(
      expect.arrayContaining(["INVOICED", "PAYMENT_FAILED", "INVOICE_REQUESTED"])
    );
  });

  it("ignores an invoice event carrying no invoice id", async () => {
    stubEvent({
      id: "evt_no_id",
      type: "invoice.paid",
      data: { object: {} },
    });
    const res = await POST(makeRequest());
    expect(res.status).toBe(200);
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it("records invoice events in the ledger, so replays are rejected", async () => {
    stubEvent(invoiceEvent("invoice.paid", {}));
    await POST(makeRequest());
    expect(tx.processedWebhookEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ type: "invoice.paid" }),
    });
  });
});

describe("a paid session that matches no PENDING order (F5)", () => {
  const paidSession = (over = {}) => ({
    id: "evt_orphan_" + Math.abs(Math.round(1e6 * 0.37)),
    type: "checkout.session.completed",
    data: {
      object: {
        payment_status: "paid",
        payment_intent: "pi_orphan_1",
        metadata: { orderId: "order_cancelled" },
        amount_total: 15469,
        total_details: { amount_tax: 969 },
        ...over,
      },
    },
  });

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    // The PENDING -> PAID transition matches nothing: the order left PENDING
    // while the customer was on the Stripe page.
    vi.mocked(tx.order.updateMany).mockResolvedValue({ count: 0 } as never);
  });

  it("acknowledges the event rather than making Stripe retry forever", async () => {
    stubEvent(paidSession());
    expect((await POST(makeRequest())).status).toBe(200);
  });

  it("does not pass silently — a captured charge is logged", async () => {
    stubEvent(paidSession());
    await POST(makeRequest());
    const logged = vi.mocked(console.error).mock.calls.flat().join(" ");
    expect(logged).toMatch(/matched no PENDING order/);
    expect(logged).toMatch(/pi_orphan_1/);
  });

  it("still records the payment intent, so refunds can find the order", async () => {
    // The refund and dispute handlers match on stripePaymentIntentId. Without
    // this the money had no record anywhere in the application.
    stubEvent(paidSession());
    await POST(makeRequest());

    const write = vi.mocked(tx.order.updateMany).mock.calls.at(-1)![0] as {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    };
    expect(write.data.stripePaymentIntentId).toBe("pi_orphan_1");
    expect(write.data.paidAt).toBeInstanceOf(Date);
  });

  it("guards that write so a replay overwrites nothing", async () => {
    stubEvent(paidSession());
    await POST(makeRequest());
    const write = vi.mocked(tx.order.updateMany).mock.calls.at(-1)![0] as {
      where: Record<string, unknown>;
    };
    expect(write.where.stripePaymentIntentId).toBeNull();
  });

  it("sends no confirmation email for an order it did not transition", async () => {
    stubEvent(paidSession());
    await POST(makeRequest());
    expect(sendOrderConfirmation).not.toHaveBeenCalled();
  });

  it("records nothing extra when there is no payment intent to record", async () => {
    stubEvent(paidSession({ payment_intent: null }));
    await POST(makeRequest());
    // Only the failed transition attempt, no follow-up write.
    expect(vi.mocked(tx.order.updateMany).mock.calls).toHaveLength(1);
  });
});
