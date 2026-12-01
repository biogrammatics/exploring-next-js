import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-guards";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";

type RouteParams = { params: Promise<{ id: string }> };

/** A parcel costing more than this is almost certainly a typo in cents. */
const MAX_SHIPPING_CENTS = 500_000;
const MAX_METHOD_LENGTH = 120;

/**
 * Record the shipping actually arranged for an order the carrier could not
 * price at checkout, releasing the fulfilment hold.
 *
 * This is the only way to clear SHIPPING_PENDING_QUOTE, and it is deliberately
 * its own endpoint rather than a field on the status PATCH: clearing the hold
 * is a statement that someone worked out what carriage costs and dealt with
 * it, not a side effect of moving a dropdown.
 *
 * It records; it does not collect. For an order still at INVOICE_REQUESTED
 * that is enough — the invoice has not been raised, so it will include the
 * shipping. For an order already paid or invoiced the money has to be
 * collected separately, and the admin screen says so.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const guard = await requireAdmin();
  if (guard.response) return guard.response;

  const { id } = await params;

  let body: { shippingMethod?: unknown; shippingCost?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  const method =
    typeof body.shippingMethod === "string" ? body.shippingMethod.trim() : "";
  if (!method) {
    return NextResponse.json(
      { error: "Name the shipping service that was arranged." },
      { status: 400 }
    );
  }
  if (method.length > MAX_METHOD_LENGTH) {
    return NextResponse.json(
      { error: `The shipping method may be at most ${MAX_METHOD_LENGTH} characters.` },
      { status: 400 }
    );
  }
  if (method === SHIPPING_PENDING_QUOTE) {
    // Writing the sentinel back would leave the hold in place while looking
    // as though it had been resolved.
    return NextResponse.json(
      { error: "That is the placeholder, not a shipping service." },
      { status: 400 }
    );
  }

  const cost = body.shippingCost;
  if (
    typeof cost !== "number" ||
    !Number.isInteger(cost) ||
    cost < 0 ||
    cost > MAX_SHIPPING_CENTS
  ) {
    return NextResponse.json(
      {
        error: `Shipping cost must be a whole number of cents between 0 and ${MAX_SHIPPING_CENTS}.`,
      },
      { status: 400 }
    );
  }

  const order = await prisma.order.findUnique({
    where: { id },
    select: {
      id: true,
      orderNumber: true,
      shippingMethod: true,
      subtotal: true,
      taxAmount: true,
    },
  });
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (order.shippingMethod !== SHIPPING_PENDING_QUOTE) {
    return NextResponse.json(
      {
        error: `Order ${order.orderNumber} already has shipping recorded (${order.shippingMethod ?? "none"}).`,
      },
      { status: 409 }
    );
  }

  // Shipping is not taxed, so the tax already on the order is unaffected.
  const total = order.subtotal + cost + order.taxAmount;

  // Conditional on the sentinel still being there, so two admins resolving
  // the same order cannot both apply their own figure.
  const { count } = await prisma.order.updateMany({
    where: { id, shippingMethod: SHIPPING_PENDING_QUOTE },
    data: { shippingMethod: method, shippingCost: cost, total },
  });
  if (count === 0) {
    return NextResponse.json(
      { error: "This order changed while you were editing it. Reload and try again." },
      { status: 409 }
    );
  }

  console.info(
    `[order ${order.orderNumber}] shipping resolved by ${guard.session.user.email}: ${method}, ${cost} cents`
  );

  const updated = await prisma.order.findUnique({
    where: { id },
    select: {
      id: true,
      status: true,
      shippingMethod: true,
      shippingCost: true,
      subtotal: true,
      taxAmount: true,
      total: true,
    },
  });
  return NextResponse.json(updated);
}
