import { countryName } from "./address";
import { escapeHtml, sendEmail } from "./mailer";
import { prisma } from "@/lib/db";
import { formatUsd } from "@/lib/money";
import {
  flattenOrderLines,
  orderLineInclude,
  type OrderLine,
} from "@/lib/order-lines";
import { SHIPPING_PENDING_QUOTE } from "@/lib/order-status";

/**
 * The order confirmation the customer receives.
 *
 * This did not exist. The confirmation page has always told customers "you
 * will receive a confirmation email shortly" and nothing sent one, so a card
 * buyer ended up with no record of what they bought — not even an order
 * number — unless they happened to keep the tab open.
 *
 * Sent once per order, at the point the order becomes real:
 *   card    — when the Stripe webhook moves it to PAID
 *   invoice — when the invoice is finalized and sent
 *
 * Deliberately NOT sent again when an invoiced order later reaches PAID.
 * Stripe emails its own receipt on payment, and a second message from us
 * saying the same thing is noise.
 *
 * Never throws. By the time this runs the order exists and the money is
 * settled or billed; failing to send mail must not undo any of that. Same
 * contract as quote-notification.ts, including constructing the Resend client
 * inside the function behind a key guard rather than at module scope (L27).
 */


export interface OrderConfirmationInput {
  orderNumber: string;
  status: "PAID" | "INVOICED";
  lines: OrderLine[];
  /** Cents. */
  subtotal: number;
  shippingCost: number;
  /** Cents. Zero outside jurisdictions where we are registered to collect. */
  taxAmount: number;
  total: number;
  shippingMethod: string | null;
  shippingName: string | null;
  shippingAddress1: string | null;
  shippingAddress2: string | null;
  shippingCity: string | null;
  shippingState: string | null;
  shippingZip: string | null;
  shippingCountry: string | null;
  paymentTermsDays: number | null;
  invoiceDueAt: Date | null;
  poNumber: string | null;
}

function formatDate(date: Date | null): string | null {
  if (!date) return null;
  return new Intl.DateTimeFormat("en-US", { dateStyle: "long" }).format(date);
}

/** Address block, omitting lines the customer did not give. */
export function formatAddress(input: OrderConfirmationInput): string[] {
  const cityLine = [input.shippingCity, input.shippingState, input.shippingZip]
    .filter(Boolean)
    .join(", ")
    .replace(/, (\S+)$/, " $1"); // "Carlsbad, CA 92011", not "Carlsbad, CA, 92011"

  return [
    input.shippingName,
    input.shippingAddress1,
    input.shippingAddress2,
    cityLine || null,
    // Spell the country out. The order stores an ISO code because that is
    // what carriers and Stripe want; a customer reading a confirmation
    // should see "United States", not "US".
    input.shippingCountry ? countryName(input.shippingCountry) : null,
  ].filter((l): l is string => !!l && l.trim().length > 0);
}

/**
 * What the customer is told about money and what happens next.
 *
 * The invoice wording has to be accurate about two things customers get wrong:
 * that nothing has been charged, and that the order is not waiting on payment.
 */
export function paymentSummary(input: OrderConfirmationInput): string {
  if (input.status === "PAID") {
    return "Payment received in full. Nothing further is due.";
  }
  const terms = input.paymentTermsDays
    ? `Net ${input.paymentTermsDays}`
    : "on the terms shown on the invoice";
  const due = formatDate(input.invoiceDueAt);
  return [
    `An invoice for ${formatUsd(input.total)} has been emailed to you separately, payable ${terms}${due ? ` (due ${due})` : ""}.`,
    "Nothing has been charged to a card. We have started on your order already — you do not need to wait for payment to clear.",
  ].join(" ");
}

/** True when shipping was never priced, so the customer must not be told $0. */
export function shippingUnpriced(input: OrderConfirmationInput): boolean {
  return (
    input.shippingCost === 0 && input.shippingMethod === SHIPPING_PENDING_QUOTE
  );
}

function shippingLine(input: OrderConfirmationInput): string {
  if (shippingUnpriced(input)) {
    return "Shipping: to be quoted — we will contact you before despatch";
  }
  const method = input.shippingMethod ? ` (${input.shippingMethod})` : "";
  return `Shipping${method}: ${formatUsd(input.shippingCost)}`;
}

export function orderConfirmationEmail(input: OrderConfirmationInput): {
  subject: string;
  text: string;
  html: string;
} {
  const subject = `Your BioGrammatics order ${input.orderNumber}`;

  const itemLines = input.lines.map(
    (l) =>
      `  ${l.quantity} x ${l.name}${" ".repeat(Math.max(1, 34 - l.name.length))}${formatUsd(l.lineTotal)}`
  );

  const text = [
    `Thank you for your order.`,
    ``,
    `Order number: ${input.orderNumber}`,
    input.poNumber ? `Purchase order: ${input.poNumber}` : null,
    ``,
    `Items`,
    ...itemLines,
    ``,
    `Subtotal: ${formatUsd(input.subtotal)}`,
    shippingLine(input),
    // Only shown when charged: a "$0.00 tax" line on an out-of-state order
    // invites a question that has no interesting answer.
    input.taxAmount > 0 ? `Sales tax: ${formatUsd(input.taxAmount)}` : null,
    `Total: ${formatUsd(input.total)}`,
    ``,
    paymentSummary(input),
    ``,
    `Shipping to`,
    ...formatAddress(input).map((l) => `  ${l}`),
    ``,
    `Questions about this order? Reply to this message and quote ${input.orderNumber}.`,
    ``,
    `BioGrammatics`,
  ]
    .filter((l): l is string => l !== null)
    .join("\n");

  // Everything below this line goes into markup, and several of these
  // fields are typed by the customer: the shipping name and address at
  // checkout, and the PO number. Unescaped, a name containing an anchor tag
  // arrived as a working link inside a DKIM-signed message from our own
  // domain (AUDIT H64). Escape at the boundary, once, rather than hoping
  // each interpolation below remembers.
  const e = escapeHtml;
  const orderNumber = e(input.orderNumber);
  const poNumber = input.poNumber ? e(input.poNumber) : null;
  const shippingMethodLabel = input.shippingMethod
    ? ` (${e(input.shippingMethod)})`
    : "";
  const addressLines = formatAddress(input).map(e);

  const row = (label: string, value: string, bold = false) =>
    `<tr><td style="padding:4px 0;${bold ? "font-weight:600;" : ""}">${label}</td>` +
    `<td align="right" style="padding:4px 0;${bold ? "font-weight:600;" : ""}">${value}</td></tr>`;

  const html = `
<div style="font-family:system-ui,-apple-system,Segoe UI,sans-serif;max-width:560px;color:#111;">
  <h2 style="margin:0 0 4px;">Thank you for your order</h2>
  <p style="margin:0 0 16px;color:#555;">
    Order <strong>${orderNumber}</strong>${poNumber ? ` &middot; PO ${poNumber}` : ""}
  </p>

  <table style="width:100%;border-collapse:collapse;font-size:14px;">
    ${input.lines
      .map((l) =>
        row(
          `${l.quantity} &times; ${e(l.name)}`,
          formatUsd(l.lineTotal)
        )
      )
      .join("")}
    <tr><td colspan="2" style="border-top:1px solid #ddd;padding-top:8px;"></td></tr>
    ${row("Subtotal", formatUsd(input.subtotal))}
    ${row(
      shippingUnpriced(input)
        ? "Shipping"
        : `Shipping${shippingMethodLabel}`,
      shippingUnpriced(input) ? "to be quoted" : formatUsd(input.shippingCost)
    )}
    ${input.taxAmount > 0 ? row("Sales tax", formatUsd(input.taxAmount)) : ""}
    ${row("Total", formatUsd(input.total), true)}
  </table>

  <p style="margin:16px 0;font-size:14px;">${e(paymentSummary(input))}</p>

  <p style="margin:16px 0 4px;font-size:14px;font-weight:600;">Shipping to</p>
  <p style="margin:0;font-size:14px;color:#444;line-height:1.5;">
    ${addressLines.join("<br>")}
  </p>

  <p style="margin:24px 0 0;font-size:13px;color:#666;">
    Questions about this order? Reply to this message and quote ${orderNumber}.
  </p>
</div>`.trim();

  return { subject, text, html };
}

/**
 * Load an order and send its confirmation. Never throws.
 *
 * Only PAID and INVOICED orders are confirmed: anything else has not become
 * real yet, and telling a customer about an order that may still fail is worse
 * than telling them nothing.
 */
export async function sendOrderConfirmation(
  orderId: string
): Promise<{ sent: boolean }> {
  try {
    // The key check lives in sendEmail, which reports an unset key the same
    // way it reports a rejected send.
    const order = await prisma.order.findUnique({
      where: { id: orderId },
      include: orderLineInclude,
    });
    if (!order) return { sent: false };
    if (order.status !== "PAID" && order.status !== "INVOICED") {
      return { sent: false };
    }

    const input: OrderConfirmationInput = {
      orderNumber: order.orderNumber,
      status: order.status,
      lines: flattenOrderLines(order),
      subtotal: order.subtotal,
      shippingCost: order.shippingCost,
      taxAmount: order.taxAmount,
      total: order.total,
      shippingMethod: order.shippingMethod,
      shippingName: order.shippingName,
      shippingAddress1: order.shippingAddress1,
      shippingAddress2: order.shippingAddress2,
      shippingCity: order.shippingCity,
      shippingState: order.shippingState,
      shippingZip: order.shippingZip,
      shippingCountry: order.shippingCountry,
      paymentTermsDays: order.paymentTermsDays,
      invoiceDueAt: order.invoiceDueAt,
      poNumber: order.poNumber,
    };

    const { subject, text, html } = orderConfirmationEmail(input);
    // Always the ordering address, never billingContactEmail: accounts
    // payable wants the invoice, the customer wants the confirmation.
    return await sendEmail({
      to: order.customerEmail,
      subject,
      text,
      html,
      context: `order ${order.orderNumber}`,
    });
  } catch (error) {
    console.error(`[order ${orderId}] confirmation email failed:`, error);
    return { sent: false };
  }
}
