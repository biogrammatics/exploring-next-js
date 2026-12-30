import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { BODY_LIMITS, readBodyText } from "@/lib/request-body";
import { stripe } from "@/lib/stripe";
import { normalizeEmail } from "@/lib/identity";
import { sendOrderConfirmation } from "@/lib/order-notification";
import { Prisma } from "@/generated/prisma/client";
import Stripe from "stripe";

type Tx = Prisma.TransactionClient;

/**
 * Fulfill an order once Stripe confirms payment. Used for both the synchronous
 * `checkout.session.completed` (card) and the delayed
 * `checkout.session.async_payment_succeeded` (ACH, etc.) events.
 */
async function handlePaidSession(
  tx: Tx,
  session: Stripe.Checkout.Session
): Promise<string | null> {
  // Do not fulfill until payment actually succeeded. For asynchronous payment
  // methods, `checkout.session.completed` arrives with payment_status "unpaid"
  // and fulfillment happens later on async_payment_succeeded.
  if (session.payment_status !== "paid") {
    return null;
  }

  const orderId = session.metadata?.orderId;
  if (!orderId) return null;

  const createAccount = session.metadata?.createAccount === "true";
  // Normalize before any User lookup/creation so a mixed-case address from
  // Stripe never creates a second User row for the same person.
  const rawEmail = session.customer_details?.email;
  const customerEmail = rawEmail ? normalizeEmail(rawEmail) : undefined;

  // Resolve (or create) the user without a check-then-create race: upsert.
  let userId: string | undefined;
  if (customerEmail) {
    if (createAccount) {
      const order = await tx.order.findUnique({
        where: { id: orderId },
        select: {
          shippingName: true,
          shippingPhone: true,
          shippingAddress1: true,
          shippingAddress2: true,
          shippingCity: true,
          shippingState: true,
          shippingZip: true,
          shippingCountry: true,
        },
      });
      const user = await tx.user.upsert({
        where: { email: customerEmail },
        update: {},
        create: {
          email: customerEmail,
          name: order?.shippingName,
          phone: order?.shippingPhone,
          address1: order?.shippingAddress1,
          address2: order?.shippingAddress2,
          city: order?.shippingCity,
          state: order?.shippingState,
          zip: order?.shippingZip,
          country: order?.shippingCountry,
        },
        select: { id: true },
      });
      userId = user.id;
    } else {
      const existing = await tx.user.findUnique({
        where: { email: customerEmail },
        select: { id: true },
      });
      userId = existing?.id;
    }
  }

  const paymentIntentId =
    typeof session.payment_intent === "string"
      ? session.payment_intent
      : undefined;

  // Conditional transition: only a still-PENDING order becomes PAID. This keeps
  // a replayed or out-of-order event from resurrecting an order that was already
  // cancelled, refunded, or advanced past PAID.
  // Reconcile the money from what Stripe actually charged. The order row was
  // written with our own tax calculation; Stripe applies the same rate but
  // rounds independently, and the charge is what the customer's statement
  // will show, so the charge wins.
  const chargedTax = session.total_details?.amount_tax;
  const chargedTotal = session.amount_total;

  const { count } = await tx.order.updateMany({
    where: { id: orderId, status: "PENDING" },
    data: {
      status: "PAID",
      orderedAt: new Date(),
      // The card path pays and commits at the same moment, so paidAt and
      // orderedAt coincide here. It is stamped all the same, so "is this
      // order paid?" has one answer for both payment methods rather than
      // meaning `status === "PAID"` for cards and something else for terms.
      paidAt: new Date(),
      ...(customerEmail && { customerEmail }),
      ...(userId && { userId }),
      ...(paymentIntentId && { stripePaymentIntentId: paymentIntentId }),
      ...(typeof chargedTax === "number" && { taxAmount: chargedTax }),
      ...(typeof chargedTotal === "number" && { total: chargedTotal }),
    },
  });

  if (count === 0) {
    // A confirmed payment that matched no PENDING row. A replay is harmless
    // and expected — the ledger already stops those reaching here twice — but
    // this also fires when an order left PENDING while the customer was on
    // the Stripe page, and ADMIN_ORDER_TRANSITIONS permits PENDING→CANCELLED.
    // That is a captured charge against an order nobody is fulfilling, and it
    // used to pass in total silence: no log, and no payment-intent id stored,
    // so the refund and dispute handlers — which match on that field — would
    // later find nothing either, leaving the money with no record anywhere.
    console.error(
      `[webhook] paid session for order ${orderId} matched no PENDING order. ` +
        `Charge ${paymentIntentId ?? "(no payment_intent)"} is captured and may need refunding.`
    );

    // Record the payment against the order regardless of its status, so a
    // later refund or dispute can still find it. Guarded on the field being
    // empty so a genuine replay overwrites nothing, and `paidAt` is stamped
    // because the money did arrive — that is a fact about the payment, not
    // about whether the order is being fulfilled.
    if (paymentIntentId) {
      await tx.order.updateMany({
        where: { id: orderId, stripePaymentIntentId: null },
        data: { stripePaymentIntentId: paymentIntentId, paidAt: new Date() },
      });
    }
  }

  // Only a real PENDING -> PAID transition earns a confirmation. A replayed
  // or out-of-order event updates nothing and must not send a second one.
  return count === 1 ? orderId : null;
}

/** A checkout session expired without payment — cancel the pending order. */
async function handleExpiredSession(tx: Tx, session: Stripe.Checkout.Session) {
  const orderId = session.metadata?.orderId;
  if (!orderId) return;
  await tx.order.updateMany({
    where: { id: orderId, status: "PENDING" },
    data: { status: "CANCELLED" },
  });
}

/** An asynchronous payment (e.g. ACH) failed after checkout. */
async function handleAsyncPaymentFailed(
  tx: Tx,
  session: Stripe.Checkout.Session
) {
  const orderId = session.metadata?.orderId;
  if (!orderId) return;
  await tx.order.updateMany({
    where: { id: orderId, status: "PENDING" },
    data: { status: "PAYMENT_FAILED" },
  });
}

/** A charge was refunded — mark the matching order refunded on a FULL refund. */
async function handleChargeRefunded(tx: Tx, charge: Stripe.Charge) {
  const paymentIntentId =
    typeof charge.payment_intent === "string"
      ? charge.payment_intent
      : undefined;
  if (!paymentIntentId) return;

  // Only a full refund flips the order to REFUNDED; partial refunds are left to
  // manual review so we do not misrepresent a still-partially-paid order.
  const fullyRefunded = charge.amount_refunded >= charge.amount;
  if (!fullyRefunded) {
    console.warn(
      `Partial refund on payment_intent ${paymentIntentId} (${charge.amount_refunded}/${charge.amount}) — left for manual review`
    );
    return;
  }

  await tx.order.updateMany({
    where: { stripePaymentIntentId: paymentIntentId, status: { not: "REFUNDED" } },
    data: { status: "REFUNDED" },
  });
}

/** A dispute (chargeback) was opened against a charge. */
async function handleDisputeCreated(tx: Tx, dispute: Stripe.Dispute) {
  const paymentIntentId =
    typeof dispute.payment_intent === "string"
      ? dispute.payment_intent
      : undefined;
  if (!paymentIntentId) return;

  await tx.order.updateMany({
    where: { stripePaymentIntentId: paymentIntentId, status: { not: "DISPUTED" } },
    data: { status: "DISPUTED" },
  });
}


/**
 * An invoice was paid in full.
 *
 * PAYMENT_FAILED is an accepted source as well as INVOICED: a failed charge
 * attempt on an invoice is not terminal, and a customer who pays after a
 * bounced attempt must still reach PAID. `orderedAt` is not stamped here — an
 * invoiced order was already committed when the invoice was sent.
 */
async function handleInvoicePaid(tx: Tx, invoice: Stripe.Invoice) {
  if (!invoice.id) return;

  // Record the money FIRST, against the invoice alone and whatever state
  // fulfilment has reached. This used to be a single update gated on
  // status IN (INVOICED, PAYMENT_FAILED), which meant an order an admin had
  // already moved to PROCESSING or SHIPPED matched nothing — and because the
  // event was still written to the ledger, the payment could never be
  // retried. Terms orders are MEANT to ship before they are paid, so that
  // was the normal path, not an edge case (AUDIT H65).
  // Stripe 20 moved the payment intent off Invoice: it now hangs off the
  // invoice's payments list. Take the first one that carries an id, which for
  // a normally-settled invoice is the charge that paid it. An invoice paid
  // out of band (a cheque marked paid in the dashboard) has no payment intent
  // at all, which is why this is optional rather than required.
  const paymentIntentId =
    invoice.payments?.data
      .map((p) => p.payment?.payment_intent)
      .find((pi): pi is string => typeof pi === "string") ?? null;

  await tx.order.updateMany({
    where: { stripeInvoiceId: invoice.id, paidAt: null },
    data: {
      paidAt: new Date(),
      // Without this, a later charge.refunded or dispute on an
      // invoice-paid order matches no row: those handlers find orders by
      // payment intent, and only the card path recorded one.
      ...(paymentIntentId ? { stripePaymentIntentId: paymentIntentId } : {}),
    },
  });

  // Then advance the lifecycle, but only from a state that has not moved on.
  // A SHIPPED order stays SHIPPED: it is now shipped AND paid, which paidAt
  // records. Rewriting it to PAID would walk fulfilment backwards.
  await tx.order.updateMany({
    where: {
      stripeInvoiceId: invoice.id,
      status: { in: ["INVOICED", "PAYMENT_FAILED"] },
    },
    data: { status: "PAID" },
  });
}

/** A payment attempt against an invoice failed. Recoverable, not terminal. */
async function handleInvoicePaymentFailed(tx: Tx, invoice: Stripe.Invoice) {
  if (!invoice.id) return;
  // Only an order still awaiting payment moves to PAYMENT_FAILED. One that
  // has shipped is not pulled backwards by a bounced attempt; it is simply
  // still unpaid, which paidAt: null already says.
  await tx.order.updateMany({
    where: { stripeInvoiceId: invoice.id, status: "INVOICED", paidAt: null },
    data: { status: "PAYMENT_FAILED" },
  });
}

/**
 * An invoice was finalized. We already record the due date when we raise one
 * ourselves, so this only backfills — the `invoiceDueAt: null` guard means an
 * invoice created by hand in the Stripe dashboard still gets its terms
 * recorded, and a replay cannot overwrite a date we already hold.
 */
async function handleInvoiceFinalized(tx: Tx, invoice: Stripe.Invoice) {
  if (!invoice.id || !invoice.due_date) return;
  await tx.order.updateMany({
    where: { stripeInvoiceId: invoice.id, invoiceDueAt: null },
    data: { invoiceDueAt: new Date(invoice.due_date * 1000) },
  });
}

/**
 * An invoice was voided or written off. The money will not arrive, so the
 * order is cancelled — which also removes it from PURCHASED_ORDER_STATUSES and
 * so withdraws the file entitlements it had been granted on credit.
 *
 * A PAID order is deliberately not matched: a void after payment is a refund
 * and belongs to the refund path, not here.
 */
async function handleInvoiceClosed(tx: Tx, invoice: Stripe.Invoice) {
  if (!invoice.id) return;

  // Stamp the write-off against any unpaid order on this invoice, including
  // one that has already shipped. Those stay SHIPPED — the goods are gone and
  // pretending otherwise helps nobody — but writtenOffAt makes a
  // shipped-and-written-off order findable, which is the one an operator
  // most needs to see.
  await tx.order.updateMany({
    where: { stripeInvoiceId: invoice.id, paidAt: null, writtenOffAt: null },
    data: { writtenOffAt: new Date() },
  });

  await tx.order.updateMany({
    where: {
      stripeInvoiceId: invoice.id,
      status: { in: ["INVOICED", "PAYMENT_FAILED", "INVOICE_REQUESTED"] },
    },
    data: { status: "CANCELLED" },
  });
}

/**
 * Route a verified Stripe event to the appropriate handler.
 *
 * Returns the id of an order that just became PAID, if any, so the caller can
 * send its confirmation AFTER the transaction commits. Sending inside the
 * transaction would hold a database connection open across a network call to
 * the mail provider, and a slow or failing send would roll back a payment we
 * have already taken.
 */
async function dispatchEvent(
  tx: Tx,
  event: Stripe.Event
): Promise<string | null> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return handlePaidSession(
        tx,
        event.data.object as Stripe.Checkout.Session
      );
    case "checkout.session.async_payment_failed":
      await handleAsyncPaymentFailed(
        tx,
        event.data.object as Stripe.Checkout.Session
      );
      break;
    case "checkout.session.expired":
      await handleExpiredSession(
        tx,
        event.data.object as Stripe.Checkout.Session
      );
      break;
    case "charge.refunded":
      await handleChargeRefunded(tx, event.data.object as Stripe.Charge);
      break;
    case "charge.dispute.created":
      await handleDisputeCreated(tx, event.data.object as Stripe.Dispute);
      break;
    case "invoice.paid":
      await handleInvoicePaid(tx, event.data.object as Stripe.Invoice);
      break;
    case "invoice.payment_failed":
      await handleInvoicePaymentFailed(tx, event.data.object as Stripe.Invoice);
      break;
    case "invoice.finalized":
      await handleInvoiceFinalized(tx, event.data.object as Stripe.Invoice);
      break;
    case "invoice.voided":
    case "invoice.marked_uncollectible":
      await handleInvoiceClosed(tx, event.data.object as Stripe.Invoice);
      break;
    default:
      // Unhandled event types are acknowledged (recorded + 200) so Stripe stops
      // retrying them.
      break;
  }
  return null;
}

/**
 * True only when the unique-constraint failure came from the event ledger
 * insert. Any other P2002 (e.g. User.email during account creation) is a real
 * processing failure and must stay retryable, not be acknowledged as a replay.
 */
function isLedgerDuplicate(err: unknown): boolean {
  if (!(err instanceof Prisma.PrismaClientKnownRequestError)) return false;
  if (err.code !== "P2002") return false;
  const meta = err.meta as { modelName?: string; target?: unknown } | undefined;
  return meta?.modelName === "ProcessedWebhookEvent";
}

export async function POST(request: NextRequest) {
  // Read as raw text, because `constructEvent` verifies the signature over the
  // exact bytes Stripe sent. Capped first: the endpoint is public and the
  // signature can only be checked once the whole body is in hand, so without
  // a cap anyone who knows the URL can make us buffer whatever they like
  // before we discover it is not from Stripe (AUDIT M73).
  const raw = await readBodyText(request, BODY_LIMITS.webhook);
  if (raw.response) return raw.response;
  const body = raw.value;
  const signature = request.headers.get("stripe-signature");

  if (!signature) {
    return NextResponse.json({ error: "Missing signature" }, { status: 400 });
  }

  let event: Stripe.Event;
  try {
    event = stripe.webhooks.constructEvent(
      body,
      signature,
      process.env.STRIPE_WEBHOOK_SECRET!
    );
  } catch (err) {
    console.error("Webhook signature verification failed:", err);
    return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  }

  try {
    // Idempotency + atomicity: record the event id and apply its side effects
    // in one transaction. A replayed event fails the unique insert (P2002); a
    // failed handler rolls back the ledger entry so Stripe's retry can reprocess.
    const paidOrderId = await prisma.$transaction(async (tx) => {
      await tx.processedWebhookEvent.create({
        data: { id: event.id, type: event.type },
      });
      return dispatchEvent(tx, event);
    });

    // After the commit, and best-effort: the payment is already recorded, so a
    // mail failure must not turn a successful webhook into a 500 that Stripe
    // would then retry against an order it has already settled.
    if (paidOrderId) await sendOrderConfirmation(paidOrderId);
  } catch (err) {
    if (isLedgerDuplicate(err)) {
      // Already processed — acknowledge so Stripe stops retrying.
      return NextResponse.json({ received: true, duplicate: true });
    }
    console.error("Webhook handler error:", err);
    // 500 tells Stripe to retry later.
    return NextResponse.json(
      { error: "Webhook handler failed" },
      { status: 500 }
    );
  }

  return NextResponse.json({ received: true });
}
