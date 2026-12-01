import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { requireAdmin } from "@/lib/auth-guards";
import {
  InvoicingUnavailableError,
  issueInvoiceForOrder,
  MAX_PO_NUMBER_LENGTH,
} from "@/lib/invoicing";

type RouteParams = { params: Promise<{ id: string }> };

/**
 * Approve an invoice request and send the invoice.
 *
 * Deliberately its own endpoint rather than a target in the admin order status
 * dropdown: approving does not merely relabel a row, it emails a real bill to
 * a real customer and extends credit. That should take an explicit action, not
 * a stray selection in a generic select.
 *
 * Idempotency and concurrency are handled inside `issueInvoiceForOrder`, which
 * only bills an order still at INVOICE_REQUESTED and refuses one that already
 * carries a Stripe invoice id.
 */
export async function POST(request: NextRequest, { params }: RouteParams) {
  const guard = await requireAdmin();
  if (guard.response) return guard.response;

  const { id } = await params;

  let body: { poNumber?: unknown; termsDays?: unknown } = {};
  try {
    const text = await request.text();
    if (text.trim()) body = JSON.parse(text);
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }

  let poNumber: string | null = null;
  if (body.poNumber !== undefined && body.poNumber !== null) {
    if (typeof body.poNumber !== "string") {
      return NextResponse.json(
        { error: "poNumber must be a string" },
        { status: 400 }
      );
    }
    const trimmed = body.poNumber.trim();
    if (trimmed.length > MAX_PO_NUMBER_LENGTH) {
      return NextResponse.json(
        { error: `A purchase order number may be at most ${MAX_PO_NUMBER_LENGTH} characters.` },
        { status: 400 }
      );
    }
    poNumber = trimmed || null;
  }

  let termsDays: number | null = null;
  if (body.termsDays !== undefined && body.termsDays !== null) {
    if (
      typeof body.termsDays !== "number" ||
      !Number.isInteger(body.termsDays) ||
      body.termsDays < 1 ||
      body.termsDays > 365
    ) {
      return NextResponse.json(
        { error: "termsDays must be a whole number of days between 1 and 365." },
        { status: 400 }
      );
    }
    termsDays = body.termsDays;
  }

  const order = await prisma.order.findUnique({
    where: { id },
    select: { id: true, status: true, orderNumber: true },
  });
  if (!order) {
    return NextResponse.json({ error: "Order not found" }, { status: 404 });
  }
  if (order.status !== "INVOICE_REQUESTED") {
    return NextResponse.json(
      {
        error: `Order ${order.orderNumber} is ${order.status}. Only an order awaiting invoicing can be billed.`,
      },
      { status: 409 }
    );
  }

  try {
    const result = await issueInvoiceForOrder(order.id, { poNumber, termsDays });
    return NextResponse.json({
      invoiceId: result.invoiceId,
      hostedInvoiceUrl: result.hostedInvoiceUrl,
      dueAt: result.dueAt,
    });
  } catch (error) {
    if (error instanceof InvoicingUnavailableError) {
      return NextResponse.json(
        { error: "Stripe is not configured in this environment." },
        { status: 503 }
      );
    }
    // The order stays at INVOICE_REQUESTED, so this is always retryable.
    console.error(`[order ${order.orderNumber}] invoice approval failed:`, error);
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "The invoice could not be sent. The order is unchanged — try again.",
      },
      { status: 502 }
    );
  }
}
