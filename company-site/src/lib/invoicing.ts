import type Stripe from "stripe";
import { prisma } from "@/lib/db";
import { getStripe } from "@/lib/stripe";
import { normalizeEmail } from "@/lib/identity";
import { flattenOrderLines, orderLineInclude } from "@/lib/order-lines";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";

/**
 * Billing an order on terms rather than taking a card.
 *
 * The shape deliberately mirrors the card path: the order row is created and
 * priced first, and Stripe is only ever told about an order that already
 * exists. The difference is which Stripe object represents the money — a
 * Checkout Session there, an Invoice here — and when the goods are released.
 *
 * Failure is recoverable by construction. An order waiting to be billed sits
 * at INVOICE_REQUESTED, and only reaches INVOICED once Stripe has finalized
 * and sent a real invoice. If any Stripe call throws, the order stays at
 * INVOICE_REQUESTED and an admin can retry; there is no state in which a
 * customer has been promised goods against an invoice that was never raised.
 */

/** Used when neither the user nor the caller specifies terms. */
export const DEFAULT_PAYMENT_TERMS_DAYS = 30;

/** Stripe caps a custom field at 40 characters of name and 140 of value. */
export const MAX_PO_NUMBER_LENGTH = 140;
const PO_FIELD_NAME = "Purchase order";

export class InvoicingUnavailableError extends Error {
  constructor() {
    super("Stripe is not configured; STRIPE_SECRET_KEY is unset.");
    this.name = "InvoicingUnavailableError";
  }
}

export interface InvoiceLine {
  description: string;
  /** Cents. Always the extended total, never the unit price. */
  amount: number;
}

type OrderForInvoice = {
  shippingCost: number;
  shippingMethod: string | null;
  items?: Parameters<typeof flattenOrderLines>[0]["items"];
  vectorOrderItems?: Parameters<typeof flattenOrderLines>[0]["vectorOrderItems"];
  strainOrderItems?: Parameters<typeof flattenOrderLines>[0]["strainOrderItems"];
};

/**
 * Flatten an order's three item tables into invoice lines, plus shipping.
 *
 * Pure, so the money arithmetic is testable without touching Stripe. Quantity
 * is folded into the description rather than passed to Stripe as a quantity:
 * the price captured on the order row is authoritative, and re-deriving a unit
 * price from it risks a rounding drift between what we charged and what the
 * invoice says.
 *
 * Shipping is skipped when it is zero AND the order carries the
 * SHIPPING_PENDING_QUOTE sentinel — that order owes shipping that was never
 * priced, and billing $0 for it would quietly write off the cost.
 */
export function buildInvoiceLines(order: OrderForInvoice): InvoiceLine[] {
  const lines: InvoiceLine[] = flattenOrderLines(order).map((line) => ({
    description:
      line.quantity > 1 ? `${line.name} (x${line.quantity})` : line.name,
    amount: line.lineTotal,
  }));

  if (order.shippingCost > 0) {
    const method =
      order.shippingMethod && order.shippingMethod !== SHIPPING_PENDING_QUOTE
        ? order.shippingMethod
        : "Shipping";
    lines.push({ description: `Shipping: ${method}`, amount: order.shippingCost });
  }

  return lines;
}

/** Terms to bill on, in days. Caller wins, then the account, then the default. */
export function resolveTermsDays(
  explicit: number | null | undefined,
  accountTerms: number | null | undefined
): number {
  const candidate = explicit ?? accountTerms ?? DEFAULT_PAYMENT_TERMS_DAYS;
  return Number.isInteger(candidate) && candidate > 0
    ? candidate
    : DEFAULT_PAYMENT_TERMS_DAYS;
}

/**
 * Where the invoice should go.
 *
 * Three levels, most specific first: the address this customer gave at
 * checkout for this order, then the one remembered on their account, then the
 * address that placed the order. A guest has no account, so the middle level
 * is simply absent for them rather than being a special case.
 *
 * Only ever one address — Stripe bills a single customer record, and sending
 * to two would split the payment history.
 */
export function resolveInvoiceEmail(
  orderEmail: string,
  orderBillingEmail: string | null | undefined,
  accountBillingEmail?: string | null
): string {
  const chosen =
    (orderBillingEmail && orderBillingEmail.trim()) ||
    (accountBillingEmail && accountBillingEmail.trim()) ||
    orderEmail;
  return normalizeEmail(chosen);
}

/** A purchase order number trimmed to what Stripe will actually print. */
export function poCustomFields(
  poNumber: string | null | undefined
): Stripe.InvoiceCreateParams.CustomField[] | undefined {
  const value = poNumber?.trim();
  if (!value) return undefined;
  return [{ name: PO_FIELD_NAME, value: value.slice(0, MAX_PO_NUMBER_LENGTH) }];
}

export interface IssueInvoiceResult {
  invoiceId: string;
  hostedInvoiceUrl: string | null;
  dueAt: Date | null;
}

/**
 * Raise, finalize and send a Stripe invoice for an order, then move it to
 * INVOICED.
 *
 * Only an order at INVOICE_REQUESTED is billable. The final status write is a
 * conditional update on that status, so a concurrent cancellation wins and an
 * admin double-clicking "approve" cannot send a second invoice.
 */
export async function issueInvoiceForOrder(
  orderId: string,
  options: { termsDays?: number | null; poNumber?: string | null } = {}
): Promise<IssueInvoiceResult> {
  const stripe = getStripe();
  if (!stripe) throw new InvoicingUnavailableError();

  const order = await prisma.order.findUnique({
    where: { id: orderId },
    include: { ...orderLineInclude, user: true },
  });
  if (!order) throw new Error(`Order ${orderId} not found`);
  if (order.status !== "INVOICE_REQUESTED") {
    throw new Error(
      `Order ${order.orderNumber} is ${order.status}; only INVOICE_REQUESTED orders can be invoiced.`
    );
  }
  if (order.stripeInvoiceId) {
    throw new Error(
      `Order ${order.orderNumber} already has invoice ${order.stripeInvoiceId}.`
    );
  }

  const email = resolveInvoiceEmail(
    order.customerEmail,
    order.billingContactEmail,
    order.user?.billingContactEmail
  );
  // Everyone is billed on the same terms; `options.termsDays` exists so an
  // admin retrying a failed invoice can override for a one-off.
  const termsDays = resolveTermsDays(options.termsDays, null);
  const poNumber = options.poNumber ?? order.poNumber;

  // Reuse the customer record when we have one, so a repeat buyer's invoices
  // collect under a single Stripe customer rather than fragmenting.
  let customerId = order.stripeCustomerId;
  if (!customerId) {
    const customer = await stripe.customers.create({
      email,
      name: order.billingName || order.shippingName || undefined,
      metadata: { orderId: order.id, orderNumber: order.orderNumber },
    });
    customerId = customer.id;
  }

  // Create the invoice BEFORE its items, with pending items excluded. Stripe
  // otherwise sweeps every unattached invoice item for this customer onto the
  // next invoice, so two orders billed concurrently for one customer would
  // cross-contaminate.
  const invoice = await stripe.invoices.create({
    customer: customerId,
    collection_method: "send_invoice",
    days_until_due: termsDays,
    pending_invoice_items_behavior: "exclude",
    custom_fields: poCustomFields(poNumber),
    description: `BioGrammatics order ${order.orderNumber}`,
    metadata: { orderId: order.id, orderNumber: order.orderNumber },
  });
  if (!invoice.id) throw new Error("Stripe returned an invoice with no id");

  for (const line of buildInvoiceLines(order)) {
    await stripe.invoiceItems.create({
      customer: customerId,
      invoice: invoice.id,
      currency: "usd",
      amount: line.amount,
      description: line.description,
    });
  }

  const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
  const sent = await stripe.invoices.sendInvoice(invoice.id);

  const dueAt = sent.due_date
    ? new Date(sent.due_date * 1000)
    : finalized.due_date
      ? new Date(finalized.due_date * 1000)
      : null;

  const { count } = await prisma.order.updateMany({
    where: { id: order.id, status: "INVOICE_REQUESTED" },
    data: {
      status: "INVOICED",
      stripeInvoiceId: invoice.id,
      stripeCustomerId: customerId,
      paymentTermsDays: termsDays,
      poNumber: poNumber ?? undefined,
      // An invoiced order is committed when the invoice goes out, not when it
      // is paid, so this is where it is "ordered". The webhook deliberately
      // does not re-stamp it on invoice.paid.
      orderedAt: new Date(),
      invoiceSentAt: new Date(),
      invoiceDueAt: dueAt,
    },
  });

  if (count === 0) {
    // The order moved while Stripe was working — most likely cancelled. The
    // invoice is real and already sent, so void it rather than leaving the
    // customer holding a bill for something we are not fulfilling.
    console.error(
      `[invoice ${invoice.id}] order ${order.orderNumber} left INVOICE_REQUESTED mid-issue; voiding.`
    );
    try {
      await stripe.invoices.voidInvoice(invoice.id);
    } catch (error) {
      console.error(`[invoice ${invoice.id}] void failed:`, error);
    }
    throw new Error(
      `Order ${order.orderNumber} changed while the invoice was being raised. Reload and try again.`
    );
  }

  return {
    invoiceId: invoice.id,
    hostedInvoiceUrl: sent.hosted_invoice_url ?? null,
    dueAt,
  };
}
