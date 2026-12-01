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

/** Stripe's tax code for delivery charges. */
export const SHIPPING_TAX_CODE = "txcd_92010001";

/**
 * Sales tax rate applied to California orders, as a percentage.
 *
 * This is the rate at the BioGrammatics business location, NOT at the
 * customer's. California sources the district portion of sales tax to the
 * seller's location for a retailer not engaged in business in the buyer's
 * district, so a low-volume in-state seller collects and reports its own
 * location's rate on every California sale.
 *
 * That is why Stripe Tax is not used for the calculation. Stripe sources
 * US sales tax to the destination, which for a San Marcos delivery added a
 * district percentage point this business is not required to collect and
 * would have to remit to a district it does not report to. Over-collecting is
 * a worse error than under-collecting: the money belongs to the customer.
 *
 * CHANGE THIS when the rate at the business location changes, or when the
 * business becomes engaged in business in other districts — at which point
 * destination sourcing applies and Stripe Tax becomes the right tool again.
 * Last confirmed 2026-12-01.
 */
export const CA_SALES_TAX_PERCENT = 7.75;

/** Display name on the invoice, and how the rate object is found again. */
const CA_TAX_RATE_NAME = "CA Sales Tax";

/**
 * Whether a destination is a California sale.
 *
 * Out-of-state orders are untaxed because there is no nexus to create an
 * obligation, not because the rate happens to be zero.
 */
export function isCaliforniaSale(address: StripeAddress | null): boolean {
  return address?.country === "US" && address?.state === "CA";
}

/** Cached per process: tax rate objects are immutable, so this never staless. */
let caTaxRateId: string | null = null;

/**
 * The Stripe TaxRate for California, created once and reused.
 *
 * Stripe tax rates are immutable, so changing CA_SALES_TAX_PERCENT creates a
 * new object rather than editing the old one — which is correct, because
 * invoices already issued must keep the rate they were charged at.
 */
async function californiaTaxRate(stripe: Stripe): Promise<string> {
  if (caTaxRateId) return caTaxRateId;

  const existing = await stripe.taxRates.list({ active: true, limit: 100 });
  const match = existing.data.find(
    (r) =>
      r.display_name === CA_TAX_RATE_NAME &&
      r.percentage === CA_SALES_TAX_PERCENT &&
      r.inclusive === false
  );
  if (match) {
    caTaxRateId = match.id;
    return match.id;
  }

  const created = await stripe.taxRates.create({
    display_name: CA_TAX_RATE_NAME,
    description: `California sales tax at the seller's location (${CA_SALES_TAX_PERCENT}%)`,
    percentage: CA_SALES_TAX_PERCENT,
    jurisdiction: "US - CA",
    country: "US",
    state: "CA",
    // Prices are pre-tax; tax is added on top.
    inclusive: false,
  });
  caTaxRateId = created.id;
  return created.id;
}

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
  /**
   * Stripe tax code. Omitted for products, which take the account default
   * (txcd_99999999, general tangible goods). Shipping is given its own code
   * because states tax delivery differently from the goods delivered, and
   * California — the only jurisdiction currently registered — generally does
   * not tax separately stated shipping at all.
   */
  taxCode?: string;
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
    lines.push({
      description: `Shipping: ${method}`,
      amount: order.shippingCost,
      taxCode: SHIPPING_TAX_CODE,
    });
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


export interface StripeAddress {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postal_code?: string;
  country?: string;
}

type AddressSource = {
  billingAddress1?: string | null;
  billingAddress2?: string | null;
  billingCity?: string | null;
  billingState?: string | null;
  billingZip?: string | null;
  billingCountry?: string | null;
  shippingAddress1?: string | null;
  shippingAddress2?: string | null;
  shippingCity?: string | null;
  shippingState?: string | null;
  shippingZip?: string | null;
  shippingCountry?: string | null;
};

/**
 * The address to put on the Stripe customer, billing first then shipping.
 *
 * Without one, Stripe cannot determine a tax location and reports the
 * customer as "unknown" even though checkout collected a full address.
 * Checkout today only captures a shipping address, so that is usually what
 * this returns.
 *
 * Returns null below a country code: a partial address is worse than none,
 * because it looks populated while still failing location lookup.
 */
export function orderAddress(order: AddressSource): StripeAddress | null {
  const billing = order.billingCountry ? "billing" : null;
  const shipping = order.shippingCountry ? "shipping" : null;
  const which = billing ?? shipping;
  if (!which) return null;

  const pick = (field: string): string | undefined => {
    const key = `${which}${field}` as keyof AddressSource;
    const value = order[key];
    return typeof value === "string" && value.trim() ? value : undefined;
  };

  return {
    line1: pick("Address1"),
    line2: pick("Address2"),
    city: pick("City"),
    state: pick("State"),
    postal_code: pick("Zip"),
    country: pick("Country"),
  };
}

/**
 * Total tax on an invoice, in cents.
 *
 * Stripe has moved this between a flat `tax` field and a `total_taxes`
 * breakdown depending on API version, so read whichever is present rather
 * than assuming one.
 */
function invoiceTax(invoice: Stripe.Invoice): number | null {
  const withTotals = invoice as unknown as {
    total_taxes?: Array<{ amount?: number }>;
    tax?: number | null;
  };
  if (Array.isArray(withTotals.total_taxes)) {
    return withTotals.total_taxes.reduce((sum, t) => sum + (t.amount ?? 0), 0);
  }
  return typeof withTotals.tax === "number" ? withTotals.tax : null;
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

  // Find this buyer's existing Stripe customer before making another one.
  //
  // This previously only consulted order.stripeCustomerId, which is null for
  // every new order, so EVERY invoice created a fresh customer. Stripe assigns
  // an invoice_prefix per customer, so the numbering also restarted at -0001
  // each time and one person accumulated duplicate records.
  //
  // Three places to look, most authoritative first: this order, the account,
  // then Stripe itself by email — the last of which is what a guest, who has
  // no account row to remember anything, relies on.
  const name = order.billingName || order.shippingName || undefined;
  const address = orderAddress(order);

  let customerId = order.stripeCustomerId ?? order.user?.stripeCustomerId ?? null;

  if (!customerId) {
    const existing = await stripe.customers.list({ email, limit: 1 });
    customerId = existing.data[0]?.id ?? null;
  }

  if (customerId) {
    // Backfill an address onto a customer that has none, so tax location
    // resolves. Only when absent: an address already on the record may be a
    // deliberate billing address that this order's shipping should not clobber.
    const current = await stripe.customers.retrieve(customerId);
    if (!current.deleted && !current.address && address) {
      await stripe.customers.update(customerId, { address, name });
    }
  } else {
    const customer = await stripe.customers.create({
      email,
      name,
      ...(address ? { address } : {}),
      metadata: { orderId: order.id, orderNumber: order.orderNumber },
    });
    customerId = customer.id;
  }

  // Remember it on the account so the next order skips the lookup entirely.
  // A guest has no account, so their continuity rests on the email search.
  if (order.userId && order.user?.stripeCustomerId !== customerId) {
    await prisma.user.update({
      where: { id: order.userId },
      data: { stripeCustomerId: customerId },
    });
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
    // Deliberately NOT automatic_tax. Stripe sources US sales tax to the
    // destination; this business collects at its own location rate. The
    // explicit rate is attached to the taxable line items below.
    custom_fields: poCustomFields(poNumber),
    description: `BioGrammatics order ${order.orderNumber}`,
    metadata: { orderId: order.id, orderNumber: order.orderNumber },
  });
  if (!invoice.id) throw new Error("Stripe returned an invoice with no id");

  // California sources tax to the seller, so the test is simply whether this
  // is a California sale — not which district the parcel is going to.
  const taxable = isCaliforniaSale(address);
  const taxRateId = taxable ? await californiaTaxRate(stripe) : null;

  for (const line of buildInvoiceLines(order)) {
    await stripe.invoiceItems.create({
      customer: customerId,
      invoice: invoice.id,
      currency: "usd",
      amount: line.amount,
      description: line.description,
      ...(line.taxCode ? { tax_code: line.taxCode } : {}),
      // Shipping carries a tax code and no rate: California does not tax
      // separately stated delivery, so the rate goes on goods only.
      ...(taxRateId && line.taxCode !== SHIPPING_TAX_CODE
        ? { tax_rates: [taxRateId] }
        : {}),
    });
  }

  const finalized = await stripe.invoices.finalizeInvoice(invoice.id);
  const sent = await stripe.invoices.sendInvoice(invoice.id);

  const dueAt = sent.due_date
    ? new Date(sent.due_date * 1000)
    : finalized.due_date
      ? new Date(finalized.due_date * 1000)
      : null;

  // Tax is computed at finalization, so the order's own total was written
  // before it existed. Take what Stripe actually billed rather than
  // recomputing it: the invoice is the document the customer pays against,
  // and the two must not disagree.
  const taxAmount = invoiceTax(sent) ?? invoiceTax(finalized) ?? 0;
  const billedTotal = sent.total ?? finalized.total ?? order.total + taxAmount;

  const { count } = await prisma.order.updateMany({
    where: { id: order.id, status: "INVOICE_REQUESTED" },
    data: {
      status: "INVOICED",
      stripeInvoiceId: invoice.id,
      stripeCustomerId: customerId,
      paymentTermsDays: termsDays,
      taxAmount,
      total: billedTotal,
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
