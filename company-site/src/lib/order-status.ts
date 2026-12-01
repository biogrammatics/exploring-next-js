import type { OrderStatus } from "@/generated/prisma/client";

/**
 * Order lifecycle, in one place. Client components import from here too, so
 * keep this file free of server-only imports.
 */
export const ORDER_STATUSES: readonly OrderStatus[] = [
  "PENDING",
  "INVOICE_REQUESTED",
  "INVOICED",
  "PAID",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "PAYMENT_FAILED",
  "REFUNDED",
  "DISPUTED",
];

export function isOrderStatus(value: unknown): value is OrderStatus {
  return (
    typeof value === "string" &&
    (ORDER_STATUSES as readonly string[]).includes(value)
  );
}

/**
 * Statuses that count as "the customer has bought this" for entitlement.
 *
 * INVOICED is in this list deliberately. An invoiced order is unpaid, but the
 * credit decision was already made when the account was approved for terms, so
 * the goods ship and the files unlock on send rather than on payment. Eight
 * query sites consume this array (catalog detail pages, the account dashboard,
 * the admin dashboard), so adding a value here is the whole entitlement change.
 *
 * INVOICE_REQUESTED is NOT in this list: that order is still awaiting an
 * admin's approval and nothing has been promised to the customer yet.
 */
export const PURCHASED_ORDER_STATUSES: readonly OrderStatus[] = [
  "INVOICED",
  "PAID",
  "PROCESSING",
  "SHIPPED",
  "DELIVERED",
];

/**
 * Transitions an admin may perform by hand. Payment-derived states
 * (PAID, PAYMENT_FAILED, REFUNDED, DISPUTED) are written ONLY by the Stripe
 * webhook and never appear as a target here: an admin can move an order
 * forward through fulfilment or cancel it, but cannot mark an unpaid order
 * as paid, declare a refund that Stripe has not issued, or reopen a refunded
 * one. Writers must apply a transition with a conditional update on the
 * expected current status (see the admin order PATCH handler).
 *
 * INVOICED is not payment-derived — we set it ourselves when the invoice is
 * finalized and sent — so it may be a source here. But INVOICED -> PAID is
 * still webhook-only (`invoice.paid`): an admin must never be able to mark an
 * invoice settled that Stripe has not collected.
 *
 * INVOICE_REQUESTED leads only to CANCELLED. Approving it is a separate
 * endpoint, because approval also sends a real invoice to a real customer and
 * must not be reachable from a generic status dropdown.
 */
export const ADMIN_ORDER_TRANSITIONS: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  PENDING: ["CANCELLED"],
  INVOICE_REQUESTED: ["CANCELLED"],
  INVOICED: ["PROCESSING", "SHIPPED", "CANCELLED"],
  PAID: ["PROCESSING", "SHIPPED", "CANCELLED"],
  PROCESSING: ["SHIPPED", "CANCELLED"],
  SHIPPED: ["DELIVERED"],
  DELIVERED: [],
  CANCELLED: [],
  PAYMENT_FAILED: ["CANCELLED"],
  REFUNDED: [],
  DISPUTED: ["CANCELLED"],
};

export function canAdminTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ADMIN_ORDER_TRANSITIONS[from].includes(to);
}

export const ORDER_STATUS_LABELS: Readonly<Record<OrderStatus, string>> = {
  PENDING: "Pending",
  INVOICE_REQUESTED: "Invoice requested",
  INVOICED: "Invoiced \u2014 awaiting payment",
  PAID: "Paid",
  PROCESSING: "Processing",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  PAYMENT_FAILED: "Payment failed",
  REFUNDED: "Refunded",
  DISPUTED: "Disputed",
};

export const ORDER_STATUS_COLORS: Readonly<Record<OrderStatus, string>> = {
  PENDING: "bg-yellow-100 text-yellow-800",
  INVOICE_REQUESTED: "bg-amber-100 text-amber-800",
  INVOICED: "bg-sky-100 text-sky-800",
  PAID: "bg-green-100 text-green-800",
  PROCESSING: "bg-indigo-100 text-indigo-800",
  SHIPPED: "bg-blue-100 text-blue-800",
  DELIVERED: "bg-gray-100 text-gray-800",
  CANCELLED: "bg-red-100 text-red-800",
  PAYMENT_FAILED: "bg-red-100 text-red-800",
  REFUNDED: "bg-purple-100 text-purple-800",
  DISPUTED: "bg-orange-100 text-orange-800",
};

/**
 * Sentinel stored in Order.shippingMethod when checkout completed while the
 * carrier API was unavailable, so admins can see shipping is still owed.
 */
export const SHIPPING_PENDING_QUOTE = "PENDING_QUOTE";

/**
 * Fulfilment hold: why this order must not be despatched yet.
 *
 * `SHIPPING_PENDING_QUOTE` has always been a label. Checkout sets it when the
 * carrier could not be reached, takes the order anyway so the sale is not
 * lost, and records that shipping is still owed — but nothing stopped an
 * admin moving that order straight to SHIPPED, despatching goods whose
 * carriage was never priced or charged (AUDIT H52 / A7).
 *
 * Invoicing made that worse rather than better. An invoiced order ships
 * before payment by design, so the moment of despatch is the last point at
 * which anything can be checked at all.
 *
 * Returns a human reason, or null when the order is fit to ship. Kept here,
 * beside the transition table, so the API and the admin screen cannot
 * disagree about what "fit to ship" means.
 */
export interface ShippingHoldSource {
  shippingMethod: string | null;
  shippingCost: number;
}

export function shippingHoldReason(
  order: ShippingHoldSource
): string | null {
  if (order.shippingMethod === SHIPPING_PENDING_QUOTE) {
    return (
      "Shipping was never priced for this order — the carrier was unreachable " +
      "at checkout, so nothing was charged for carriage. Record the shipping " +
      "actually arranged before despatching."
    );
  }
  return null;
}

/** True when the order may not move to SHIPPED yet. */
export function isHeldFromShipping(order: ShippingHoldSource): boolean {
  return shippingHoldReason(order) !== null;
}

/**
 * Statuses the hold applies to.
 *
 * Only despatch is blocked. An order can still be picked and packed
 * (PROCESSING) or cancelled while shipping is being sorted out; it is handing
 * the parcel to a carrier that must not happen.
 */
export function holdBlocksTransition(to: OrderStatus): boolean {
  return to === "SHIPPED" || to === "DELIVERED";
}
